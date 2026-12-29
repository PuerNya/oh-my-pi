import { expect, it } from "bun:test";
import * as path from "node:path";
import { historyIds } from "./helpers/codex-history";
import { setCodexCompatibleSessionOrigin } from "@oh-my-pi/pi-ai/providers/codex-compatible-state";
import { stream } from "@oh-my-pi/pi-ai/stream";
import type { Context, UserMessage } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { codexSamplingSource } from "../src/providers/codex-compatible-history";
import {
	captureFetch,
	codexResponseEvents,
	createCodexTestContext,
	installCodexTestHooks,
	parseTurnMetadata,
	requireRecord,
	sseResponse,
	toSse,
	wsSession,
} from "./helpers/tai5";

installCodexTestHooks();

const timestamp = 1760000000123;
const uuid7 = /^msg_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

it("keeps saved input identities when an earlier same-millisecond sibling is removed on a fork", async () => {
	const first = `msg_${Bun.randomUUIDv7()}`;
	const second = `msg_${Bun.randomUUIDv7()}`;
	const context: Context = {
		messages: [
			{ role: "user", timestamp, content: "same", codexMessageId: first },
			{ role: "user", timestamp, content: "same", codexMessageId: second },
			{ role: "developer", timestamp, content: "note", codexMessageId: `msg_${Bun.randomUUIDv7()}` },
		],
	};
	const parent = await historyIds(Bun.randomUUIDv7(), context);
	const fork = await historyIds(Bun.randomUUIDv7(), { messages: structuredClone(context.messages.slice(1)) });
	expect(parent.slice(0, 2)).toEqual([first, second]);
	expect(fork).toEqual(parent.slice(1));
});

it("rebuilds the saved Codex prefix and newly appended messages in a fresh process", async () => {
	const sessionId = Bun.randomUUIDv7();
	const context: Context = {
		systemPrompt: ["base", "additional"],
		messages: [
			{ role: "user", timestamp, content: "first" },
			{ role: "user", timestamp, content: "second" },
			{ role: "user", timestamp, content: "second" },
			{ role: "developer", timestamp, content: "note" },
		],
	};
	const first = await historyIds(sessionId, context);
	expect(first).toHaveLength(6);
	expect(new Set(first).size).toBe(first.length);
	for (const id of first.slice(1)) expect(id).toMatch(uuid7);
	expect(first[1].slice(4, 17)).toBe(sessionId.slice(0, 13));
	for (const id of first.slice(2)) expect(Number.parseInt(id.slice(4, 17).replace("-", ""), 16)).toBe(timestamp);
	context.messages[0] = {
		role: "user",
		timestamp,
		content: "first",
		providerPayload: {
			type: "openaiResponsesHistory",
			provider: "openai",
			items: [{ type: "message", id: first[2], role: "user", content: [{ type: "input_text", text: "first" }] }],
		},
	};
	context.messages.push({ role: "user", timestamp: timestamp + 1, content: "new" });
	const appended = await historyIds(sessionId, context);
	expect(appended.slice(0, -1)).toEqual(first);
	expect(appended.at(-1)).toMatch(uuid7);
	const child = Bun.spawn(
		[
			process.execPath,
			"--no-install",
			"--no-env-file",
			path.join(import.meta.dir, "helpers/codex-history.ts"),
			JSON.stringify({ sessionId, context }),
		],
		{ stdout: "pipe", stderr: "inherit", timeout: 15_000 },
	);
	const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	expect(exitCode).toBe(0);
	expect(JSON.parse(output)).toEqual(appended);
	const fork = await historyIds(Bun.randomUUIDv7(), context);
	for (const [index, id] of appended.entries()) {
		if (index === 2) expect(fork[index]).toBe(id);
		else expect(fork[index]).not.toBe(id);
	}
	expect(await historyIds(sessionId, { ...context, messages: context.messages.slice(-1) })).toEqual([
		first[0],
		first[1],
		appended.at(-1)!,
	]);
}, 20_000);

const model = buildModel({
	api: "codex-compatible-responses",
	id: "gpt-6.3-astra",
	name: "Gateway",
	provider: "openai",
	baseUrl: "http://127.0.0.1:2455/backend-api",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 16384,
	preferWebsockets: false,
});

const id = (n: number) => `resp_${n.toString(16).padStart(32, "0")}`;
const mail = (n: number, threadId: string, recipient = "/root"): UserMessage => ({
	role: "user",
	timestamp: n,
	attribution: "agent",
	content: `report ${n}`,
	codexMail: {
		id: `delivery-${n}`,
		provider: model.provider,
		responseId: id(n),
		threadId,
		native: { id: `amsg_${Bun.randomUUIDv7()}`, author: `/root/sender${n}`, recipient },
	},
});

it.each(["cold_resume", "cold_fork", "warm_fork"] as const)(
	"%s re-registers retained mail for this recipient until actually sampled",
	async historyInitialization => {
		const fetch = captureFetch((_request, index) =>
			sseResponse(toSse(codexResponseEvents({ text: "reply", responseId: id(index) }))),
		);
		const context = createCodexTestContext();
		using original = wsSession("source", { apiKey: "test", fetch, reasoning: "low" });
		context.messages.push(mail(10, "source"), mail(11, "source", "/root/other"));
		const accepted = await stream(model, context, original).result();
		expect(accepted.providerPayload).toMatchObject({ codexConsumedMail: expect.arrayContaining(["delivery-10"]) });
		context.messages.push(accepted);
		const threadId = historyInitialization === "cold_resume" ? "source" : "fork";
		using restored = wsSession(threadId, { apiKey: "test", fetch, reasoning: "low" });
		setCodexCompatibleSessionOrigin(restored.providerSessionState, threadId, { historyInitialization });
		context.messages.push(mail(12, threadId));
		const sample = async (filter = false) => {
			const reply = await stream(model, context, {
				...restored,
				onPayload: filter
					? payload => {
							const body = requireRecord(payload, "request");
							const items = body.input as Record<string, unknown>[];
							body.input = items.filter(item => item.author !== "/root/sender10");
						}
					: undefined,
			}).result();
			expect(reply.stopReason).toBe("stop");
			context.messages.push(reply);
			return parseTurnMetadata(requireRecord(fetch.requests.at(-1)!.body.client_metadata, "metadata"));
		};
		expect((await sample(true)).predecessor_response_ids).toEqual([id(0), id(12)]);
		expect(await sample()).not.toHaveProperty("predecessor_response_ids");
		expect((await sample()).predecessor_response_ids).toEqual([id(2)]);
	},
);

it("treats retained native mail in a restored compaction as unknown once, scoped to the recipient", async () => {
	const fetch = captureFetch((_request, index) =>
		sseResponse(toSse(codexResponseEvents({ text: "reply", responseId: id(index) }))),
	);
	using options = wsSession("recipient", { apiKey: "test", fetch, reasoning: "low" });
	setCodexCompatibleSessionOrigin(options.providerSessionState, options.sessionId, {
		historyInitialization: "cold_resume",
	});
	const context: Context = {
		messages: [
			{
				role: "user",
				content: "history",
				timestamp: 1,
				providerPayload: {
					type: "openaiResponsesHistory",
					items: ["/root", "/root/other"].map(recipient => ({
						type: "agent_message",
						id: `amsg_${Bun.randomUUIDv7()}`,
						author: "/root/sender",
						recipient,
						content: [{ type: "input_text", text: "report" }],
					})),
				},
			},
		],
	};
	const first = await stream(model, context, options).result();
	expect(first.stopReason).toBe("stop");
	expect(first.providerPayload).toMatchObject({ codexConsumedMail: [expect.stringMatching(/^amsg_/)] });
	context.messages.push(first);
	await stream(model, context, options).result();
	const turns = fetch.requests.map(req => parseTurnMetadata(requireRecord(req.body.client_metadata, "turn")));
	expect(turns[0]).not.toHaveProperty("predecessor_response_ids");
	expect(turns[1].predecessor_response_ids).toEqual([id(0)]);
});

it("loses the same-turn predecessor after partial output until a successful sample", async () => {
	const fetch = captureFetch(() => sseResponse(toSse(codexResponseEvents({ text: "reply", responseId: id(1) }))));
	using options = wsSession("recipient", { apiKey: "test", fetch, reasoning: "low" });
	const context = createCodexTestContext();
	const accepted = await stream(model, context, options).result();
	expect(accepted.stopReason).toBe("stop");
	const source = () => codexSamplingSource(model, context, options.sessionId, true, false);
	context.messages.push(accepted, { ...accepted, stopReason: "error" });
	expect(source().predecessorIds).toEqual([id(1)]);
	context.messages.push({ ...accepted, stopReason: "aborted", codexPartialOutput: true });
	expect(source().startNewTurn).toBe(false);
	expect(source().predecessorIds).toBeUndefined();
	context.messages.push({ ...accepted, responseId: id(2) });
	expect(source().predecessorIds).toEqual([id(2)]);
});
