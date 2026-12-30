import { afterEach, describe, expect, it, vi } from "bun:test";
import * as ai from "@oh-my-pi/pi-ai";
import type { Api, AssistantMessage, Model, ModelSpec } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { cfgOffline } from "@oh-my-pi/pi-coding-agent/config/auxiliary-model-policy";
import type { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { createModelJobWidgetAuthor } from "@oh-my-pi/pi-coding-agent/job-widgets/author";
import { createModelJobCaptionWriter } from "@oh-my-pi/pi-coding-agent/job-widgets/caption";
import { CostGate } from "@oh-my-pi/pi-coding-agent/session/cost-gate";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { createAssistantMessage } from "../helpers/agent-session-setup";
import { rejectionOf } from "../helpers/rejection";

function chainModel(id: string): Model<Api> {
	return buildModel({
		id,
		name: id,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 4096,
		maxTokens: 1024,
		api: "test-widget-chain",
		provider: "llama.cpp",
		baseUrl: "http://127.0.0.1:8080/v1",
	} as ModelSpec<Api>) as Model<Api>;
}

const primary = chainModel("widget-primary");
const backup = chainModel("widget-backup");

function completion(text: string, error?: string): AssistantMessage {
	const message = createAssistantMessage(text);
	message.usage.cost.total = error ? 0.25 : 0.5;
	if (error) {
		message.content = [];
		message.stopReason = "error";
		message.errorMessage = error;
	}
	return message;
}

const request = { jobId: "job-1", brief: { kind: "bash" as const, command: "make" }, sources: [] };
const signal = new AbortController().signal;

/** `widget` assigned to `primary` with `backup` as its configured fallback; `primary` always errors. */
function setup(backupReply: AssistantMessage) {
	const settings = Settings.isolated({
		modelRoles: { widget: "llama.cpp/widget-primary" },
		"retry.fallbackChains": { widget: ["llama.cpp/widget-backup"] },
	});
	const modelRegistry = {
		getAvailable: () => {
			if (cfgOffline.get(settings)) throw new Error("Offline mode read every provider's catalog");
			return [primary, backup];
		},
		getAvailableForProviders: (providers: ReadonlySet<string>) =>
			[primary, backup].filter(model => providers.has(model.provider)),
		getApiKey: async () => "test-key",
		resolver: () => async () => "test-key",
	} as unknown as ModelRegistry;
	const sent: string[] = [];
	const complete = vi.spyOn(ai, "completeSimple").mockImplementation(async model => {
		sent.push(model.id);
		return model.id === primary.id ? completion("", "primary route down") : backupReply;
	});
	const costGate = new CostGate(settings, 0, () => {});
	const options = { settings, modelRegistry, sessionId: () => "sess", costGate: () => costGate };
	return { options, sent, costGate, complete };
}

describe("job widget model chain", () => {
	afterEach(() => vi.restoreAllMocks());

	it("writes the spec with the role's fallback when the primary errors, charging both attempts", async () => {
		const { options, sent, costGate } = setup(completion('{"rules":[]}'));
		const reported: Array<{ cost: number; stopReason: string; prompt: string }> = [];
		const author = createModelJobWidgetAuthor({
			...options,
			onUsage: (message, prompt) =>
				reported.push({ cost: message.usage.cost.total, stopReason: message.stopReason, prompt }),
		});

		expect(await author(request, signal)).toEqual({ rules: [] });
		expect(sent).toEqual([primary.id, backup.id]);
		expect(costGate.spent).toBe(0.75);
		// Each attempt is reported once, with the same user turn it was sent.
		expect(reported.map(({ cost, stopReason }) => ({ cost, stopReason }))).toEqual([
			{ cost: 0.25, stopReason: "error" },
			{ cost: 0.5, stopReason: "stop" },
		]);
		expect(reported[0]!.prompt).toContain("make");
		expect(reported[1]!.prompt).toBe(reported[0]!.prompt);
	});

	it("keeps the launch language through a role fallback, not the language of the viewer or shell command", async () => {
		const { options, complete } = setup(completion("等待测试结束"));
		const caption = withLocale("fr", () => createModelJobCaptionWriter(options));
		await withLocale("en", () => caption({ ...request.brief, captionLocale: "zh-Hans" }, signal));
		await withLocale("en", () => caption(request.brief, signal));
		const prompts = complete.mock.calls.map(([, context]) => context.systemPrompt?.[0]);
		expect(prompts).toEqual([
			expect.stringMatching(/Simplified Chinese\.\s*$/),
			expect.stringMatching(/Simplified Chinese\.\s*$/),
			expect.stringMatching(/French\.\s*$/),
			expect.stringMatching(/French\.\s*$/),
		]);
		for (const [, context, stream] of complete.mock.calls) {
			const input = JSON.stringify(context.messages);
			expect(input).toContain(request.brief.command);
			expect(input).not.toContain("zh-Hans");
			expect(stream?.disableReasoning).toBe(true);
		}
	});

	it("never treats an external job's locale as free-form instructions", async () => {
		const { options, complete } = setup(completion("Build finished"));
		await createModelJobCaptionWriter(options)(
			{ ...request.brief, captionLocale: "en\nUNTRUSTED_INSTRUCTION" },
			signal,
		);
		const [, context] = complete.mock.calls[0]!;
		expect(JSON.stringify(context)).not.toContain("UNTRUSTED_INSTRUCTION");
		expect(context.systemPrompt?.[0]).toMatch(/English\.\s*$/);
	});

	it("fails with the last error once every candidate has failed", async () => {
		const { options, sent } = setup(completion("", "backup route down"));
		const caption = createModelJobCaptionWriter(options);
		expect(await rejectionOf(caption(request.brief, signal))).toMatchObject({ message: "backup route down" });
		expect(sent).toEqual([primary.id, backup.id]);
	});

	it("offline mode writes nothing unless the chain is on the session model's provider", async () => {
		const { options, sent } = setup(completion('{"rules":[]}'));
		cfgOffline.set(options.settings, true);
		let sessionProvider: string | undefined = "anthropic";
		const author = createModelJobWidgetAuthor({ ...options, getSessionProvider: () => sessionProvider });

		expect(await author(request, signal)).toBeUndefined();
		sessionProvider = undefined;
		expect(await author(request, signal)).toBeUndefined();
		expect(sent).toEqual([]);

		sessionProvider = "llama.cpp";
		expect(await author(request, signal)).toEqual({ rules: [] });
		expect(sent).toEqual([primary.id, backup.id]);
	});
});
