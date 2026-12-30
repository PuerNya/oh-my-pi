import { describe, expect, it } from "bun:test";
import type { StreamFn } from "@oh-my-pi/pi-agent-core";
import { codexRotationRoute } from "@oh-my-pi/pi-ai/providers/codex-compatible-rotation";
import { countCodexTurnItems } from "@oh-my-pi/pi-ai/providers/codex-compatible-state";
import { streamSimple } from "@oh-my-pi/pi-ai/stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Effort } from "@oh-my-pi/pi-catalog/effort";
import type { CodexSessionPolicy } from "@oh-my-pi/pi-catalog/types";
import { PersistentThinking } from "@oh-my-pi/pi-coding-agent/session/persistent-thinking";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { captureFetch, createStatefulCodexSse, sseResponse } from "../../ai/test/helpers/tai5";
import { assistantMessage, stubTool, useSessionHarness } from "./helpers/agent-session-9";

const h = useSessionHarness({ workbench: "test-key" });
const limits = { contextWindow: 128000, maxTokens: 8192 };

function gateway(policy: CodexSessionPolicy, id = "gpt-5.4-mini") {
	return buildModel({
		api: "codex-compatible-responses",
		id,
		name: "Gateway",
		provider: "workbench",
		baseUrl: "http://127.0.0.1:2455/v1",
		input: ["text"],
		...limits,
		reasoning: true,
		preferWebsockets: false,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		...policy,
	});
}

function transport(summary: string) {
	const fetch = captureFetch((_, i) =>
		sseResponse(createStatefulCodexSse(i === 3 ? summary : `Answer ${i}`, `resp_${i}`)),
	);
	const send: StreamFn = (model, context, options) => streamSimple(model, context, { ...options, fetch });
	return { requests: fetch.requests, send };
}

const prompts = ["First request with original details", "Second request", "Most recent task", "Continue verbatim"];

describe("Codex gateway session policy", () => {
	it("omits the budget without gateway limits", () => {
		expect(h.create({ model: gateway({}) }).session.codexBudget).toBeNull();
	});

	it("previews a retired generation without spending a request or starting another handoff", async () => {
		const { requests, send } = transport("unused");
		const model = gateway({ maxRequests: 5, sessionRotationFormat: "newSession" });
		const { session } = h.create({ model, streamFn: send, sideStreamFn: send });
		await session.prompt(prompts[0]);
		const route = codexRotationRoute(model);
		const generation = session.sessionManager.getCodexGeneration(route)!;
		await session.sessionManager.commitCodexInput({ ...generation, retire: true }, () =>
			expect(session.sessionId).toBe(generation.upstreamId),
		);
		const snapshot = session.codexBudget;
		expect(snapshot).toEqual({
			inputItems: (requests[0].body.input as unknown[]).length + 1,
			requests: 1,
			maxRequests: 5,
			nextAction: "rotate",
		});
		expect(session.codexBudget).toEqual(snapshot);
		expect(requests).toHaveLength(1);
		await session.prompt(prompts[1]);
		expect(requests).toHaveLength(2);
		expect(requests[1].headers.get("session-id")).not.toBe(generation.upstreamId);
		expect(session.codexBudget).toMatchObject({ requests: 1, nextAction: "none" });
	});

	it.each(["off", "dialogue", "newSession"] as const)(
		"rotates with %s and retains the live user input",
		async format => {
			const { requests, send } = transport(
				format === "dialogue"
					? JSON.stringify({ user: "Historical goal", assistant: "Historical progress" })
					: "## Goal\nHistorical goal\n## Progress\nHistorical progress",
			);
			const model = gateway({ maxRequests: 3, sessionRotationFormat: format, sessionRotationNotice: true });
			const { session } = h.create({ model, streamFn: send, sideStreamFn: send });
			const id = session.sessionId;
			const notices: string[] = [];
			session.subscribe(event => {
				if (event.type === "notice" && event.source === "compaction") notices.push(event.message);
			});
			for (const prompt of prompts.slice(0, 3)) await session.prompt(prompt);
			expect(session.codexBudget).toMatchObject({ requests: 3, maxRequests: 3, nextAction: "rotate" });
			await session.prompt(prompts[3]);
			expect(notices).toHaveLength(1);
			expect(JSON.stringify(requests.map(r => r.body.input))).not.toContain(notices[0]);
			expect(session.sessionId).toBe(id);
			const ids = requests.map(r => r.headers.get("session-id"));
			expect(ids.slice(0, 3)).toEqual([id, id, id]);
			expect(ids[3]).not.toBe(id);
			const input = JSON.stringify(requests.at(-1)!.body.input);
			expect(input).toContain(prompts[3]);
			expect(
				requests.every(
					r => r.url.endsWith("/responses") && !JSON.stringify(r.body.input).includes("compaction_trigger"),
				),
			).toBe(true);
			if (format === "off") {
				expect(ids).toHaveLength(4);
				expect(input).toContain(prompts[0]);
			} else {
				expect(ids).toHaveLength(5);
				expect(JSON.stringify(requests[3].body.input)).not.toContain(prompts[3]);
				expect(input).toContain("Historical progress");
				expect(input).not.toContain(prompts[0]);
				if (format === "dialogue") {
					expect(ids[4]).toBe(ids[3]);
					expect(requests[4].body.input).toContainEqual(
						expect.objectContaining({
							role: "assistant",
							content: [expect.objectContaining({ text: "Historical progress" })],
						}),
					);
				} else {
					expect(ids[4]).not.toBe(ids[3]);
					expect(ids[4]).not.toBe(id);
				}
			}
		},
	);

	it("counts accepted and new effort updates without committing a session pin", () => {
		const astra = gateway({}, "gpt-6.3-astra");
		const model = { ...astra, provider: "openai", compat: { ...astra.compat, supportsConfigurationUpdate: true } };
		const reply = assistantMessage(model, [{ type: "text", text: "Answer" }], {
			providerPayload: {
				type: "openaiResponsesHistory",
				provider: model.provider,
				dt: true,
				items: [{ type: "message", role: "assistant", content: "Answer" }],
				codexEffort: { base: "low", update: "high" },
			},
		});
		const next = { role: "user" as const, content: "Continue", timestamp: 20 };
		const options = { sessionId: "main", providerSessionState: new Map(), reasoning: Effort.Low };
		expect(countCodexTurnItems(model, [reply, next], options)).toBe(4);
		expect(countCodexTurnItems(model, [next], options)).toBe(1);
		expect(countCodexTurnItems({ ...model, reasoningMode: "pro" }, [reply, next], options)).toBe(2);
		expect(options.providerSessionState.size).toBe(0);
	});

	it.each(["threshold", "rotation"] as const)("compacts a full input before adding Ultra via %s", async mode => {
		const { requests, send } = transport("## Goal\nResume after enabling delegation");
		const model = {
			...gateway(
				{ maxMessages: 8, ...(mode === "rotation" && { maxRequests: 4, sessionRotationFormat: "newSession" }) },
				"gpt-6.3-astra",
			),
			useResponsesLite: false,
		};
		h.registry.registerProvider(model.provider, {
			api: model.api,
			baseUrl: model.baseUrl,
			apiKey: "test-key",
			models: [{ ...model, ...limits }],
		});
		h.defer(() => h.registry.unregisterProvider(model.provider));
		const { session } = h.create({
			model,
			tools: [stubTool("task")],
			persistentThinking: new PersistentThinking({ root: true }),
			streamFn: (target, context, options) => {
				const request = session.prepareConversationRequest(target, context, options ?? {});
				return send(target, request.context, request.options);
			},
			sideStreamFn: send,
			settings: { "compaction.enabled": mode === "threshold", "compaction.methodOrder": ["handoff"] },
		});
		session.setThinkingLevel(Effort.High);
		for (const text of prompts.slice(0, 3)) await session.prompt(text);
		expect(requests[2].body.input).toHaveLength(6);
		session.setThinkingLevel(Effort.Ultra);
		const snapshot = session.codexBudget;
		expect(snapshot).toEqual({
			inputItems: 8,
			maxMessages: 8,
			...(mode === "rotation" && { requests: 3, maxRequests: 4 }),
			nextAction: "none",
		});
		expect(session.codexBudget).toEqual(snapshot);
		await session.prompt(prompts[3]);
		expect(requests).toHaveLength(5);
		const input = requests[4].body.input as unknown[];
		expect(input.length).toBeLessThanOrEqual(8);
		expect(JSON.stringify(input)).toContain("Resume after enabling delegation");
		expect(JSON.stringify(input)).toContain(prompts[3]);
		expect(JSON.stringify(input)).toMatch(/task tool proactively/i);
	});

	it("uses a single handoff when the input limit and generation limit coincide", async () => {
		const { requests, send } = transport("## Goal\nResume the existing review");
		const model = gateway({ maxRequests: 3, maxMessages: 7, sessionRotationFormat: "newSession" });
		const { session } = h.create({
			model,
			streamFn: send,
			sideStreamFn: send,
			settings: { "compaction.enabled": true, "compaction.methodOrder": ["remote", "handoff", "soft"] },
		});
		for (const prompt of prompts) await session.prompt(prompt);
		expect(requests).toHaveLength(5);
		expect(JSON.stringify(requests[4].body.input)).toContain("Resume the existing review");
		expect(JSON.stringify(requests[4].body.input)).toContain(prompts[3]);
		expect((requests[4].body.input as unknown[]).length).toBeLessThanOrEqual(7);
		expect(requests.every(r => !r.url.endsWith("/compact"))).toBe(true);
	});

	it("counts a summary which spends the last slot before dispatching inference", async () => {
		const { requests, send } = transport("## Goal\nReview in progress");
		const model = gateway({ maxRequests: 4, maxMessages: 7, sessionRotationFormat: "newSession" });
		const { session } = h.create({ model, streamFn: send, sideStreamFn: send });
		for (const prompt of prompts) await session.prompt(prompt);
		const ids = requests.map(r => r.headers.get("session-id"));
		expect(ids).toHaveLength(5);
		expect(ids[3]).toBe(session.sessionId);
		expect(ids[4]).not.toBe(session.sessionId);
		expect(JSON.stringify(requests[4].body.input)).toContain("Review in progress");
	});

	it("keeps the original history and isolates a rejected dialogue instead of replaying malformed JSON", async () => {
		const { requests, send } = transport('{"assistant":"no user"}');
		const { session } = h.create({
			model: gateway({ maxRequests: 3, sessionRotationFormat: "dialogue" }),
			streamFn: send,
			sideStreamFn: send,
		});
		for (const prompt of prompts) await session.prompt(prompt);
		expect(requests).toHaveLength(5);
		expect(requests[4].headers.get("session-id")).not.toBe(requests[3].headers.get("session-id"));
		expect(JSON.stringify(requests[4].body.input)).toContain(prompts[0]);
		expect(JSON.stringify(requests[4].body.input)).not.toContain("no user");
	});

	it.each([false, true])("does not refund requests when navigating back (reopen: %s)", async reopen => {
		const { requests, send } = transport("unused");
		const model = gateway({ maxRequests: 2 });
		const manager = SessionManager.create(h.dir.path(), h.dir.join("sessions"));
		const file = manager.getSessionFile()!;
		let { session } = h.create({ model, streamFn: send, sessionManager: manager });
		await session.prompt(prompts[0]);
		const first = manager.getBranch().find(entry => entry.type === "message" && entry.message.role === "assistant")!;
		await session.prompt(prompts[1]);
		await session.navigateTree(first.id, { summarize: false });
		if (reopen) {
			manager.appendCustomEntry("branch-selected", {});
			await session.dispose();
			await manager.close();
			const restored = await SessionManager.open(file);
			session = h.create({
				model,
				streamFn: send,
				sessionManager: restored,
				messages: restored.buildSessionContext().messages,
			}).session;
		}
		expect(session.codexBudget).toMatchObject({ requests: 2, nextAction: "rotate" });
		await session.prompt(prompts[2]);
		expect(requests[2].headers.get("session-id")).not.toBe(requests[0].headers.get("session-id"));
		const input = JSON.stringify(requests[2].body.input);
		expect(input).toContain(prompts[0]);
		expect(input).not.toContain(prompts[1]);
	});

	it("resumes the remaining request budget and never leaks a previous generation into a fresh session", async () => {
		const { requests, send } = transport("ok");
		const model = gateway({ maxRequests: 2 });
		const manager = SessionManager.create(h.dir.path(), h.dir.join("sessions"));
		const file = manager.getSessionFile()!;
		const first = h.create({ model, streamFn: send, sessionManager: manager });
		await first.session.prompt("before restart");
		await first.session.dispose();
		await manager.close();
		const restored = await SessionManager.open(file);
		const { session } = h.create({
			model,
			streamFn: send,
			sessionManager: restored,
			messages: restored.buildSessionContext().messages,
		});
		await session.prompt("after restart");
		await session.prompt("new generation");
		const [firstId, secondId, thirdId] = requests.map(r => r.headers.get("session-id"));
		expect(firstId).toBe(restored.getSessionId());
		expect(secondId).toBe(firstId);
		expect(thirdId).not.toBe(firstId);
		const fresh = session.freshSession()!;
		await session.prompt("fresh identity");
		expect(requests[3].headers.get("session-id")).toBe(fresh.sessionId);
	});
});
