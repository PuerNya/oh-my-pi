import { describe, expect, it, vi } from "bun:test";
import { scheduler } from "node:timers/promises";
import { type } from "@oh-my-pi/omptype";
import { NO_AUTH_SENTINEL } from "@oh-my-pi/pi-ai/auth-retry";
import { getProviderDetails } from "@oh-my-pi/pi-ai/provider-details";
import { countCodexInputItems } from "@oh-my-pi/pi-ai/providers/codex-compatible-input";
import {
	buildTransformedCodexRequestBody,
	prewarmOpenAICodexResponses,
} from "@oh-my-pi/pi-ai/providers/codex-compatible-responses";
import type { Context, UserMessage } from "@oh-my-pi/pi-ai/types";
import {
	bindCodexCompatibleHistory,
	resetOpenAICodexHistoryAfterCompaction,
	setCodexCompatibleSessionOrigin,
} from "@oh-my-pi/pi-ai/providers/codex-compatible-state";
import { stream, streamSimple } from "@oh-my-pi/pi-ai/stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Effort } from "@oh-my-pi/pi-catalog/effort";
import type { ModelSpec } from "@oh-my-pi/pi-catalog/types";
import { setInteractiveHost, USER_AGENT } from "@oh-my-pi/pi-utils";
import { withEnv } from "./helpers";
import {
	captureFetch,
	CHATGPT_BACKEND,
	codexResponseEvents,
	createCodexTestContext,
	createCodexTestModel,
	createCodexTestToken,
	installCodexTestHooks,
	installScriptedWebSocket,
	MockWebSocket,
	nextTurn,
	parseTurnMetadata,
	replyWithAnswer,
	requireRecord,
	sseResponse,
	toSse,
	wsSession,
} from "./helpers/tai5";

installCodexTestHooks();

const endpoint = "http://127.0.0.1:2455/backend-api";
const gateway = (spec: Partial<ModelSpec<"codex-compatible-responses">> = {}) =>
	buildModel({
		api: "codex-compatible-responses",
		id: "gpt-5.4-mini",
		name: "Gateway",
		provider: "workbench",
		baseUrl: endpoint,
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
		preferWebsockets: true,
		compat: { extraBody: { gateway_route: "local" } },
		...spec,
	});

function expectBaseInstructions(item: unknown, namespace: string, prompt: string): void {
	const { id, role, content } = requireRecord(item, "base instructions");
	expect(role).toBe("developer");
	if (!Array.isArray(content)) throw new Error("Expected developer content blocks");
	expect(content).toHaveLength(1);
	const block = requireRecord(content[0], "base instruction text");
	expect(block.type).toBe("input_text");
	if (typeof block.text !== "string") throw new Error("Expected developer instruction text");
	expect(block.text).toBe(prompt);
	expect(id).toBe(`msg_${Bun.randomUUIDv5(block.text, namespace)}`);
}

describe("codex-compatible-responses", () => {
	it("keeps Ultra and Persistent independent of speed and maps off to the lowest gateway depth", async () => {
		const model = gateway({
			preferWebsockets: false,
			serviceTiers: ["priority", "ultrafast"],
			thinking: {
				mode: "effort",
				efforts: [Effort.Low, Effort.High, Effort.Max, Effort.Ultra, Effort.Persistent],
				effortMap: { ultra: "high" },
			},
		});
		const fetch = captureFetch();
		const context = createCodexTestContext();
		const options = { apiKey: "test", fetch };
		await streamSimple(model, context, { ...options, reasoning: Effort.Ultra, serviceTier: "priority" }).result();
		await streamSimple(model, context, { ...options, reasoning: Effort.Persistent }).result();
		await streamSimple(model, context, {
			...options,
			reasoning: Effort.Ultra,
			forceReasoningOff: true,
			serviceTier: "ultrafast",
		}).result();
		expect(fetch.requests[0].body).toMatchObject({ reasoning: { effort: "high" }, service_tier: "priority" });
		expect(fetch.requests[1].body.reasoning).toMatchObject({ effort: "disabled" });
		expect(fetch.requests[2].body.service_tier).toBe("ultrafast");
		expect(fetch.requests[2].body.reasoning).toMatchObject({ effort: "low" });
	});

	it("keeps a gateway's default depth distinct from off in direct and simple requests", async () => {
		const model = gateway({
			preferWebsockets: false,
			thinking: { mode: "effort", efforts: [Effort.Medium, Effort.High], defaultLevel: Effort.High },
		});
		const fetch = captureFetch();
		const context = createCodexTestContext();
		const options = { apiKey: "test", fetch };
		await streamSimple(model, context, options).result();
		await stream(model, context, { ...options, reasoning: "none" }).result();
		await stream(model, context, { ...options, reasoning: "high", disableReasoning: true }).result();
		expect(fetch.requests.map(({ body }) => body.reasoning)).toMatchObject([
			{ effort: "high" },
			{ effort: "medium" },
			{ effort: "medium" },
		]);
	});

	const interrupted = {
		type: "response.failed",
		response: { status: "failed", error: { code: "upstream_stream_break", message: "Upstream stream ended" } },
	};

	it("retries a gateway break before output without spending another generation slot", async () => {
		vi.spyOn(scheduler, "wait").mockResolvedValue(undefined);
		const fetch = captureFetch((_, i) =>
			sseResponse(toSse(i === 0 ? [interrupted] : codexResponseEvents({ text: "recovered" }))),
		);
		const model = gateway({ maxRequests: 2, preferWebsockets: false });
		using options = wsSession("gateway-break", { apiKey: "test", fetch });
		const context = createCodexTestContext();
		const reply = await stream(model, context, options).result();
		expect(reply.content).toMatchObject([{ type: "text", text: "recovered" }]);
		await stream(model, nextTurn(context, reply, "more"), options).result();
		expect(fetch.requests.map(r => r.headers.get("session-id"))).toEqual([
			"gateway-break",
			"gateway-break",
			"gateway-break",
		]);
	});

	it.each([
		["text_delta", codexResponseEvents({ text: "partial" }).slice(0, 3)],
		[
			"toolcall_start",
			[
				{
					type: "response.output_item.added",
					item: { type: "function_call", id: "fc_a", call_id: "call_a", name: "read", arguments: "" },
				},
			],
		],
	] as const)("does not replay a gateway break after %s", async (kind, events) => {
		const fetch = captureFetch(() => sseResponse(toSse([...events, interrupted])));
		const response = stream(gateway({ preferWebsockets: false }), createCodexTestContext(), {
			apiKey: "test",
			fetch,
		});
		const emitted = [];
		for await (const event of response) emitted.push(event.type);
		expect(emitted.filter(type => type === kind)).toHaveLength(1);
		expect((await response.result()).stopReason).toBe("error");
		expect(fetch.requests).toHaveLength(1);
	});

	it("keeps completed custom input for execution and replay when the terminal item is empty", async () => {
		const item = { type: "custom_tool_call", id: "ctc_edit", call_id: "call_edit", name: "edit", input: "" };
		const fetch = captureFetch(() =>
			sseResponse(
				toSse([
					{ type: "response.output_item.added", item },
					{ type: "response.custom_tool_call_input.delta", item_id: item.id, delta: "part" },
					{ type: "response.custom_tool_call_input.done", item_id: item.id, input: "partial draft" },
					{ type: "response.output_item.done", item },
					{ type: "response.completed", response: { status: "completed" } },
				]),
			),
		);
		const response = stream(gateway({ preferWebsockets: false }), createCodexTestContext(), {
			apiKey: "test",
			fetch,
		});
		const ended = [];
		for await (const event of response) if (event.type === "toolcall_end") ended.push(event.toolCall.arguments);
		const reply = await response.result();
		expect(ended).toEqual([{ input: "partial draft" }]);
		expect(reply.content).toMatchObject([{ type: "toolCall", arguments: { input: "partial draft" } }]);
		expect(reply.providerPayload).toMatchObject({ items: [{ input: "partial draft" }] });
	});

	it("counts only calls absent from native history, distinguishing call kinds sharing an id", async () => {
		const model = gateway({ preferWebsockets: false });
		const reply = await stream(model, createCodexTestContext(), { apiKey: "test", fetch: captureFetch() }).result();
		reply.providerPayload = {
			type: "openaiResponsesHistory",
			provider: model.provider,
			items: [{ type: "function_call", name: "read", call_id: "call_a", arguments: "{}" }],
		};
		reply.content = [
			{ type: "toolCall", name: "read", id: "call_a|fc_a", arguments: {} },
			{ type: "toolCall", name: "edit", customWireName: "edit", id: "call_a|ctc_a", arguments: { input: "edit" } },
		];
		expect(countCodexInputItems(model, [reply])).toBe(2);
	});

	it("surfaces a connection limit after tool input without replaying over either transport", async () => {
		const ws = installScriptedWebSocket(socket => {
			socket.sendJson({
				type: "response.output_item.added",
				item: { type: "function_call", id: "fc_a", call_id: "call_a", name: "read", arguments: "" },
			});
			socket.sendJson({ type: "response.function_call_arguments.delta", item_id: "fc_a", delta: '{"path":' });
			socket.sendJson({
				type: "error",
				code: "websocket_connection_limit_reached",
				message: "connection limit reached",
			});
		});
		const fetch = captureFetch();
		using options = wsSession("ws-limit-tool", { fetch, maxHttpAttempts: 3 });
		const response = stream(gateway(), createCodexTestContext(), options);
		const deltas = [];
		for await (const event of response) if (event.type === "toolcall_delta") deltas.push(event.delta);
		expect(deltas).toEqual(['{"path":']);
		expect((await response.result()).stopReason).toBe("error");
		expect(ws.requests).toHaveLength(1);
		expect(fetch.requests).toHaveLength(0);
	});

	it("returns an interrupted stream to the session when it owns the retry budget", async () => {
		const fetch = captureFetch(() => sseResponse(toSse([interrupted])));
		const result = await stream(gateway({ preferWebsockets: false }), createCodexTestContext(), {
			apiKey: "test",
			fetch,
			maxHttpAttempts: 1,
		}).result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("upstream_stream_break");
		expect(fetch.requests).toHaveLength(1);
	});

	it.each([
		[{}, 0, true],
		[{ input_tokens_details: { cached_tokens: 0 } }, 0, undefined],
		[{ prompt_cache_hit_tokens: 40 }, 40, undefined],
	] as const)("distinguishes gateway cache counters %j", async (counts, read, missing) => {
		const usage = { input_tokens: 100, output_tokens: 1, total_tokens: 101, ...counts };
		const fetch = captureFetch(() => sseResponse(toSse(codexResponseEvents({ text: "ok", response: { usage } }))));
		const result = await stream(gateway({ preferWebsockets: false }), createCodexTestContext(), {
			apiKey: "test",
			fetch,
		}).result();
		expect(result.usage.cacheReadMissing).toBe(missing);
		expect(result.usage.cacheRead).toBe(read);
		expect(result.usage.input).toBe(100 - read);
	});
	it("rotates concurrent callers once per budget, excluding rejected requests and separating models", async () => {
		const fetch = captureFetch((_, i) =>
			i === 0
				? new Response("request rejected", { status: 400 })
				: sseResponse(toSse(codexResponseEvents({ text: "ok" }))),
		);
		using options = wsSession("rotation-sse", { apiKey: "test", fetch, maxHttpAttempts: 1 });
		const model = gateway({ preferWebsockets: false, maxRequests: 2 });
		const initial = createCodexTestContext();
		expect((await stream(model, initial, options).result()).stopReason).toBe("error");
		const calls = await Promise.all([1, 2, 3, 4].map(() => stream(model, initial, options).result()));
		expect(calls.map(call => call.stopReason)).toEqual(["stop", "stop", "stop", "stop"]);
		await stream(gateway({ id: "other", preferWebsockets: false, maxRequests: 2 }), initial, options).result();
		const ids = fetch.requests.map(r => r.headers.get("session-id"));
		expect(ids.slice(0, 3)).toEqual([options.sessionId, options.sessionId, options.sessionId]);
		expect(ids[3]).not.toBe(options.sessionId);
		expect(ids[4]).toBe(ids[3]);
		expect(ids[5]).toBe(options.sessionId);
		expect(fetch.requests[3].body).toMatchObject({
			prompt_cache_key: ids[3],
			client_metadata: { session_id: ids[3], thread_id: ids[3] },
		});
		expect(fetch.requests[3].headers.get("thread-id")).toBe(ids[3]);
	});

	it.each([false, true])("charges an interrupted SSE fork only after acceptance (accepted: %p)", async accepted => {
		const events = accepted
			? [{ type: "response.created", response: { id: "resp_summary" } }, interrupted]
			: [interrupted];
		const fetch = captureFetch((_, i) => sseResponse(toSse(i === 1 ? events : codexResponseEvents({ text: "ok" }))));
		using options = wsSession("fork-budget", { apiKey: "test", fetch, maxHttpAttempts: 1 });
		const model = gateway({ preferWebsockets: false, maxRequests: 2 });
		const context = createCodexTestContext();
		await stream(model, context, options).result();
		const summary = await stream(model, context, { ...options, cursorRole: "fork" }).result();
		expect(summary.stopReason).toBe("error");
		await stream(model, context, options).result();
		expect(fetch.requests).toHaveLength(3);
		expect(fetch.requests[2].headers.get("session-id") === options.sessionId).toBe(!accepted);
	});

	it("does not spend a generation slot on a cancelled fork or a first-frame WebSocket refusal", async () => {
		const ws = installScriptedWebSocket(socket => socket.sendJson(interrupted));
		const fetch = captureFetch();
		using options = wsSession("fork-refusal", { fetch, maxHttpAttempts: 1, preferWebsockets: false });
		const model = gateway({ maxRequests: 2 });
		const context = createCodexTestContext();
		await stream(model, context, options).result();
		const fork = { ...options, cursorRole: "fork" as const, preferWebsockets: true };
		const cancelled = await stream(model, context, { ...fork, signal: AbortSignal.abort() }).result();
		expect(cancelled.stopReason).toBe("aborted");
		expect(ws.requests).toHaveLength(0);
		const refused = await stream(model, context, fork).result();
		expect(refused.stopReason).toBe("error");
		expect(ws.requests).toHaveLength(1);
		await stream(model, context, options).result();
		expect(fetch.requests.map(request => request.headers.get("session-id"))).toEqual([
			options.sessionId,
			options.sessionId,
		]);
	});
	it("counts a same-route soft summary even though it uses a separate cursor", async () => {
		const fetch = captureFetch();
		using options = wsSession("shared-budget", { apiKey: "test", fetch });
		const model = gateway({ preferWebsockets: false, maxRequests: 2 });
		const context = createCodexTestContext();
		await stream(model, context, options).result();
		await stream(model, context, {
			...options,
			cursorRole: "fork",
			codexCompaction: {
				operationId: "summarize",
				implementation: "responses",
				phase: "pre_turn",
				strategy: "prefix_compaction",
				trigger: "auto",
				reason: "context_limit",
			},
		}).result();
		await stream(model, context, options).result();
		const ids = fetch.requests.map(request => request.headers.get("session-id"));
		expect(ids).toHaveLength(3);
		expect(ids[1]).toBe(options.sessionId);
		expect(ids[2]).not.toBe(options.sessionId);
	});

	it("does not debit a cancelled waiter or let it bypass an in-flight request", async () => {
		const first = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const fetch = captureFetch(async (_, index) => {
			if (!index) {
				first.resolve();
				await release.promise;
			}
			return sseResponse(toSse(codexResponseEvents({ text: "done" })));
		});
		using options = wsSession("rotation-cancel", { apiKey: "test", fetch });
		const model = gateway({ maxRequests: 2, preferWebsockets: false });
		const context = createCodexTestContext();
		const running = stream(model, context, options).result();
		await first.promise;
		const controller = new AbortController();
		const cancelled = stream(model, context, { ...options, signal: controller.signal }).result();
		controller.abort();
		try {
			expect((await cancelled).stopReason).toBe("aborted");
		} finally {
			release.resolve();
		}
		await running;
		await stream(model, context, options).result();
		await stream(model, context, options).result();
		expect(fetch.requests.map(r => r.headers.get("session-id"))).toEqual([
			options.sessionId,
			options.sessionId,
			expect.not.stringMatching(/^rotation-cancel$/),
		]);
	});

	it("starts a new WebSocket without an old delta anchor when the generation changes", async () => {
		const ws = installScriptedWebSocket();
		using options = wsSession("rotation-ws");
		const model = gateway({ maxRequests: 2 });
		const context = createCodexTestContext();
		const turn = nextTurn(context, await stream(model, context, options).result(), "second");
		const next = nextTurn(turn, await stream(model, turn, options).result(), "third");
		await stream(model, next, options).result();
		expect(ws.requests[1].previous_response_id).toBe("resp_1");
		expect(ws.requests[2]).not.toHaveProperty("previous_response_id");
		expect(ws.requests[2].input).toContainEqual(expect.objectContaining({ id: "msg_1" }));
		expect(ws.sockets).toHaveLength(2);
		expect(ws.headers(1)?.["session-id"]).not.toBe(options.sessionId);
		expect(ws.requests[2].prompt_cache_key).toBe(ws.headers(1)?.["session-id"]);
	});

	it("checks the complete effective item count before building a WebSocket delta", async () => {
		const ws = installScriptedWebSocket();
		using options = wsSession("limited-ws");
		const model = gateway({ maxMessages: 2 });
		const context = createCodexTestContext();
		const first = await stream(model, context, options).result();
		expect(first.stopReason).toBe("stop");
		const failed = await stream(model, nextTurn(context, first, "more"), options).result();
		expect(failed.stopReason).toBe("error");
		expect(failed.errorMessage).toContain("maxMessages");
		expect(ws.requests).toHaveLength(1);
	});
	it.each(["openai", "workbench"])(
		"uses the Astra Lite defaults and honors explicit summary selection on %s",
		async provider => {
			const fetch = captureFetch();
			const model = gateway({ id: "gpt-6.3-astra", provider, preferWebsockets: false, compat: {} });
			const context = createCodexTestContext();
			context.tools = [{ name: "lookup", description: "Search", parameters: type({ query: "string" }) }];
			using options = wsSession("astra-defaults", { apiKey: "test", fetch });
			await withEnv({ PI_CODEX_RESPONSES_LITE: undefined, PI_CODEX_CONCURRENT_SUMMARIES: undefined }, async () => {
				await stream(model, context, options).result();
				await stream(model, context, {
					...options,
					reasoning: "low",
					reasoningSummary: "detailed",
					textVerbosity: "high",
					toolChoice: "required",
					include: ["output.encrypted_content"],
				}).result();
			});
			const [initial, explicit] = fetch.requests;
			expect(initial.headers.get("x-openai-internal-codex-responses-lite")).toBe("true");
			expect(initial.body).toMatchObject({
				model: "gpt-6.3-astra",
				parallel_tool_calls: false,
				store: false,
				text: { verbosity: "low" },
			});
			expect(initial.body.reasoning).toEqual({ effort: "low", context: "all_turns" });
			expect(initial.body).not.toHaveProperty("tools");
			expect(initial.body).not.toHaveProperty("stream_options");
			expect(initial.body.input).toHaveProperty("0.type", "additional_tools");
			expect(explicit.body).toMatchObject({
				reasoning: { effort: "low", context: "all_turns", summary: "detailed" },
				tool_choice: "auto",
				text: { verbosity: "high" },
			});
			if (provider === "openai") {
				expect(explicit.body.stream_options).toEqual({ reasoning_summary_delivery: "sequential_cutoff" });
				expect(explicit.body.include).toEqual(["reasoning.encrypted_content", "output.encrypted_content"]);
			} else {
				expect(explicit.body).not.toHaveProperty("stream_options");
				expect(explicit.body.include).toEqual(["reasoning.encrypted_content"]);
			}
		},
	);

	it("omits unsupported verbosity and context and honors a serial full-Responses prompt", async () => {
		const fetch = captureFetch();
		await stream(gateway({ preferWebsockets: false }), createCodexTestContext(), {
			apiKey: "test",
			fetch,
			responsesLite: false,
			reasoningContext: "all_turns",
			textVerbosity: "high",
			providerOptions: { parallelToolCalls: false },
		}).result();
		const [{ body }] = fetch.requests;
		expect(body).not.toHaveProperty("text");
		expect(body.reasoning).toEqual({ summary: "auto" });
		expect(body.parallel_tool_calls).toBe(false);
	});

	it.each([
		["openai", "gpt-6.3-astra", true, true],
		["workbench", "gpt-6.3-astra", true, false],
		["openai-codex", "gpt-6.3-astra", false, false],
		["openai", "gpt-6-luna", true, false],
	] as const)("gates effort updates on %s/%s (enabled=%s)", async (provider, id, enabled, updates) => {
		const fetch = captureFetch();
		const model = gateway({
			provider,
			id,
			preferWebsockets: false,
			compat: { supportsConfigurationUpdate: enabled },
		});
		using options = wsSession("astra-update", { apiKey: "test", fetch });
		const initial = createCodexTestContext();
		const first = await stream(model, initial, { ...options, reasoning: "low" }).result();
		await stream(model, nextTurn(initial, first, "change"), { ...options, reasoning: "high" }).result();
		const change = fetch.requests[1].body;
		expect(change.reasoning).toHaveProperty("effort", updates ? "low" : "high");
		expect(parseTurnMetadata(requireRecord(change.client_metadata, "change")).reasoning_effort).toBe("high");
		expect(JSON.parse(fetch.requests[1].headers.get("x-codex-turn-metadata")!).reasoning_effort).toBe("high");
		const items = (body: Record<string, unknown>) =>
			(body.input as Record<string, unknown>[]).filter(item => item.type === "configuration_update");
		const update = (effort: string) => ({ type: "configuration_update", reasoning: { effort } });
		expect(items(change)).toEqual(updates ? [update("high")] : []);
		const saved = [
			update("high"),
			update("low"),
			{ type: "message", role: "user", content: "earlier" },
			update("medium"),
		];
		await stream(
			model,
			{
				messages: [
					{
						role: "user",
						timestamp: 10,
						content: "history",
						providerPayload: { type: "openaiResponsesHistory", provider, items: saved },
					},
				],
			},
			{ ...options, sessionId: "restored", reasoning: "low" },
		).result();
		expect(items(fetch.requests[2].body)).toEqual(updates ? [update("low"), update("medium")] : []);
		expect(saved.slice(0, 2)).toEqual([update("high"), update("low")]);
	});

	it("sends native structured output without mutating a caller's schema or reusing it for a plain turn", async () => {
		const fetch = captureFetch();
		const model = gateway({ id: "gpt-6.3-astra", provider: "openai", preferWebsockets: false });
		const schema = {
			type: "object",
			properties: { data: { type: "string" } },
			required: ["data"],
			additionalProperties: false,
		};
		using options = wsSession("astra-schema", { fetch, apiKey: "test", reasoning: "low" });
		const prompt = createCodexTestContext();
		const context = { ...prompt, outputSchema: schema };
		await stream(model, context, options).result();
		await stream(model, { ...context, outputSchemaStrict: false }, { ...options, responsesLite: false }).result();
		await stream(model, prompt, options).result();
		for (const [index, strict] of [true, false].entries()) {
			expect(fetch.requests[index].body.text).toEqual({
				verbosity: "low",
				format: { type: "json_schema", strict, name: "codex_output_schema", schema },
			});
		}
		expect(fetch.requests[2].body.text).toEqual({ verbosity: "low" });
		await stream(gateway({ preferWebsockets: false }), context, {
			...options,
			responsesLite: false,
			onPayload(payload) {
				const format = requireRecord(
					requireRecord(requireRecord(payload, "payload").text, "text").format,
					"format",
				);
				requireRecord(format.schema, "schema").title = "wire-only";
			},
		}).result();
		expect(fetch.requests[3].body.text).toEqual({
			format: {
				type: "json_schema",
				strict: true,
				schema: { ...schema, title: "wire-only" },
				name: "codex_output_schema",
			},
		});
		expect(schema).not.toHaveProperty("title");
		const invalid = await stream(model, { ...prompt, outputSchema: { type: "invalid" } }, options).result();
		expect(invalid.stopReason).toBe("error");
		expect(fetch.requests).toHaveLength(4);
	});

	it("does not dispatch when the session cannot save the selected effort; previews and side calls do not commit", async () => {
		const fetch = captureFetch();
		using options = wsSession("astra-commit", { fetch, apiKey: "test", reasoning: "low" });
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const context: Context = {
			messages: [{ role: "user", content: "request", timestamp: 42, codexMessageId: `msg_${Bun.randomUUIDv7()}` }],
		};
		bindCodexCompatibleHistory(
			options.providerSessionState,
			() => options.sessionId,
			() => ({ windowNumber: 0, contextWindowId: Bun.randomUUIDv7() }),
			undefined,
			{
				read: () => undefined,
				commit: async () => {
					throw new Error("session storage unavailable");
				},
			},
		);
		await buildTransformedCodexRequestBody(model, context, options);
		const side = await stream(model, context, { ...options, cursorRole: "fork" }).result();
		expect(side.stopReason).toBe("stop");
		const failed = await stream(model, context, { ...options, reasoning: "high" }).result();
		expect(failed.stopReason).toBe("error");
		expect(failed.errorMessage).toContain("session storage unavailable");
		expect(fetch.requests).toHaveLength(1);
	});

	it("replays accepted Astra changes on a fork and retires them only after a committed compaction", async () => {
		const fetch = captureFetch();
		using options = wsSession("astra-parent", { fetch, apiKey: "test" });
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const initial = createCodexTestContext();
		const low = await stream(model, initial, { ...options, reasoning: "low" }).result();
		const changed = nextTurn(initial, low, "switch");
		const high = await stream(model, changed, { ...options, reasoning: "high" }).result();
		const inherited = structuredClone(nextTurn(changed, high, "resume"));
		const update = (effort: string) => ({ type: "configuration_update", reasoning: { effort } });
		const compaction = {
			operationId: "new-window",
			trigger: "manual",
			phase: "standalone_turn",
			reason: "user_requested",
			strategy: "memento",
		} as const;
		const snapshot = await buildTransformedCodexRequestBody(model, inherited, {
			...options,
			reasoning: "medium",
			forkEffortControls: true,
			codexCompaction: { ...compaction, implementation: "responses_compaction_v2" },
		});
		expect(snapshot.reasoning?.effort).toBe("low");
		expect(snapshot.input?.filter(item => item.type === "configuration_update")).toEqual([update("high")]);
		for (const [sessionId, reasoning] of [
			["astra-fork", "medium"],
			["astra-parent", "high"],
		] as const) {
			using fresh = wsSession(sessionId, { fetch, apiKey: "test" });
			const reply = await stream(model, inherited, { ...fresh, reasoning }).result();
			const request = fetch.requests.at(-1)!.body;
			const items = request.input as Record<string, unknown>[];
			expect(request.reasoning).toHaveProperty("effort", reasoning);
			expect(items.filter(item => item.type === "configuration_update")).toEqual([
				update("high"),
				update(reasoning),
			]);
			const index = items.findIndex(item => item.type === "configuration_update");
			expect(items[index - 1].content).toEqual([{ type: "input_text", text: "switch" }]);
			expect(items.at(-2)?.content).toEqual([{ type: "input_text", text: "resume" }]);
			expect(items.at(-1)).toEqual(update(reasoning));
			await stream(model, nextTurn(inherited, reply, "same"), { ...fresh, reasoning }).result();
			const subsequent = fetch.requests.at(-1)!.body.input as Record<string, unknown>[];
			expect(subsequent.filter(item => item.type === "configuration_update")).toEqual([
				update("high"),
				update(reasoning),
			]);
			expect(subsequent.at(-1)?.role).toBe("user");
		}
		resetOpenAICodexHistoryAfterCompaction({ ...options, compaction });
		const rewritten: Context = {
			messages: [
				{ role: "user", timestamp: 42, historyRewriteAt: 42, content: "summary" },
				...inherited.messages.slice(-3),
			],
		};
		const answer = await stream(model, rewritten, { ...options, reasoning: "medium" }).result();
		const after = fetch.requests.at(-1)!.body;
		expect(after.reasoning).toHaveProperty("effort", "medium");
		expect(after.input).not.toContainEqual(update("high"));
		using cold = wsSession("astra-parent", { fetch, apiKey: "test" });
		await stream(model, nextTurn(rewritten, answer, "next"), { ...cold, reasoning: "high" }).result();
		const resumed = fetch.requests.at(-1)!.body;
		expect(resumed.reasoning).toHaveProperty("effort", "high");
		expect((resumed.input as Record<string, unknown>[]).filter(item => item.type === "configuration_update")).toEqual(
			[update("high")],
		);
	});

	it("refreshes a switched model's effort even at the same level without inheriting a stale pin on return", async () => {
		const fetch = captureFetch();
		using options = wsSession("astra-switch", { fetch, apiKey: "test" });
		const first = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const second = gateway({ provider: "openai", id: "gpt-6-astra", preferWebsockets: false });
		let context = createCodexTestContext();
		for (const [model, reasoning] of [
			[first, "low"],
			[second, "low"],
			[first, "high"],
		] as const) {
			const reply = await stream(model, context, { ...options, reasoning }).result();
			expect(reply.stopReason).toBe("stop");
			const { body } = fetch.requests.at(-1)!;
			expect(body.reasoning).toHaveProperty("effort", reasoning);
			if (fetch.requests.length > 1)
				expect((body.input as unknown[]).at(-1)).toEqual({
					type: "configuration_update",
					reasoning: { effort: reasoning },
				});
			context = nextTurn(context, reply, "switch");
		}
	});

	it("keeps the prewarmed Astra baseline while exposing the selected effort on each WebSocket turn", async () => {
		const ws = installScriptedWebSocket((socket, frame, index) => {
			if (frame.generate === false) {
				socket.sendJson({
					type: "response.completed",
					response: { id: "resp_warm", status: "completed", output: [] },
				});
			} else replyWithAnswer(socket, frame, index);
		});
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra" });
		using options = wsSession("astra-warm", { reasoning: "low" });
		const first = createCodexTestContext();
		await prewarmOpenAICodexResponses(model, { ...options, prefix: first });
		const reply = await stream(model, first, { ...options, reasoning: "high" }).result();
		await stream(model, nextTurn(first, reply, "back"), options).result();
		expect(ws.requests.map(request => requireRecord(request.reasoning, "reasoning").effort)).toEqual([
			"low",
			"low",
			"low",
		]);
		expect(
			ws.requests.map(request => parseTurnMetadata(requireRecord(request.client_metadata, "turn")).reasoning_effort),
		).toEqual(["low", "high", "low"]);
		for (const [i, effort] of ["high", "low"].entries()) {
			expect(ws.requests[i + 1].input).toEqual([
				expect.objectContaining({ role: "user" }),
				{ type: "configuration_update", reasoning: { effort } },
			]);
		}
	});

	it("binds auto routing to Codex accounts, not an opaque gateway token or a reviewer", async () => {
		const fetch = captureFetch();
		const context = createCodexTestContext();
		const apiKey = createCodexTestToken("fixture", "eu");
		for (const provider of ["workbench", "openai-codex"]) {
			const model = gateway({ provider, id: "gpt-6.3-astra", preferWebsockets: false });
			await stream(model, context, { apiKey, fetch }).result();
			await stream(model, context, {
				apiKey,
				fetch,
				headers:
					provider === "workbench" ? { "x-codex-routing-hint": "manual" } : { "x-codex-guardian": "reviewer" },
			}).result();
		}
		const [custom, manual, account, reviewer] = fetch.requests;
		for (const field of ["x-codex-routing-hint", "chatgpt-account-id", "x-openai-internal-codex-residency"])
			expect(custom.headers.has(field)).toBe(false);
		expect(manual.headers.get("x-codex-routing-hint")).toBe("manual");
		expect(account.headers.get("x-codex-routing-hint")).toBe("model=gpt-6.3-astra");
		expect(account.headers.get("x-openai-internal-codex-residency")).toBe("eu");
		expect(reviewer.headers.has("x-codex-routing-hint")).toBe(false);
	});

	it("bounds workspace snapshots separately and keeps tool inventory out of the handshake", async () => {
		const fetch = captureFetch();
		using options = wsSession("astra-metadata", { fetch });
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const states = options.providerSessionState!;
		const old = { repo: { associated_remote_urls: { origin: "https://example.org/one" } } };
		const inventory = { sample: { name: "reader", functions: {} } };
		setCodexCompatibleSessionOrigin(states, "astra-metadata", {
			historyInitialization: "cold_resume",
			preConnectWorkspaces: old,
			workspaces: {
				repo: {
					has_changes: true,
					associated_remote_urls: { ...old.repo.associated_remote_urls, other: "x".repeat(8100) },
				},
			},
			toolNamespacesInfo: inventory,
			usageAttribution: "retain",
			experimentalFeatures: ["respect_system_proxy", "unknown", "network_proxy", "network_proxy"],
		});
		await stream(model, createCodexTestContext(), {
			...options,
			clientMetadata: { window_number: "stale", feature: "测试" },
		}).result();
		const [{ body, headers }] = fetch.requests;
		expect(headers.get("x-codex-beta-features")).toBe("network_proxy,respect_system_proxy,remote_compaction_v2");
		expect(headers.get("x-codex-exclude")).toBe("tools");
		const header = JSON.parse(headers.get("x-codex-turn-metadata")!);
		expect(header).toMatchObject({ workspaces: old, window_number: 0, feature: "测试" });
		expect(header).not.toHaveProperty("tool_namespaces_info");
		const meta = requireRecord(body.client_metadata, "turn");
		expect(String(meta["x-codex-turn-metadata"]).length).toBeLessThanOrEqual(8096);
		const turn = parseTurnMetadata(meta);
		expect(turn.tool_namespaces_info).toEqual(inventory);
		expect(turn.workspaces).toEqual({ repo: { ...old.repo, has_changes: true } });
		expect(turn).not.toHaveProperty("sampling_request_id");
		expect(turn).not.toHaveProperty("predecessor_response_ids");
	});

	it("rejects oversize and reserved metadata before dispatching or recording an effort change", async () => {
		const fetch = captureFetch();
		using options = wsSession("bad-meta", { fetch });
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		for (const [key, value] of [
			["turn_id", "invalid"],
			["note", "é".repeat(65)],
		]) {
			const result = await stream(model, createCodexTestContext(), {
				...options,
				reasoning: "high",
				clientMetadata: { [key]: value },
			}).result();
			expect(result.stopReason).toBe("error");
			expect(result.errorMessage).toContain("responses_api_metadata");
			expect(result.errorMessage).not.toContain(value);
		}
		await stream(model, createCodexTestContext(), { ...options, reasoning: "low" }).result();
		expect(fetch.requests).toHaveLength(1);
		expect(fetch.requests[0].body.reasoning).toHaveProperty("effort", "low");
	});

	it("sends the Codex routing fields, parallel tool policy and summary controls without opting into a cache TTL", async () => {
		const fetch = captureFetch();
		const model = gateway({ provider: "openai", preferWebsockets: false, compat: {} });
		await withEnv({ PI_CODEX_CONCURRENT_SUMMARIES: undefined }, async () => {
			await stream(model, createCodexTestContext(), { apiKey: "test", sessionId: "thread", fetch }).result();
		});
		const [{ headers, body }] = fetch.requests;
		expect(Object.keys(body)).toEqual([
			"model",
			"stream",
			"input",
			"tools",
			"tool_choice",
			"parallel_tool_calls",
			"reasoning",
			"store",
			"stream_options",
			"include",
			"prompt_cache_key",
			"client_metadata",
		]);
		expect(body).toMatchObject({
			tools: [],
			tool_choice: "auto",
			parallel_tool_calls: true,
			store: false,
			stream: true,
			reasoning: { summary: "auto" },
			stream_options: { reasoning_summary_delivery: "sequential_cutoff" },
			include: ["reasoning.encrypted_content"],
			prompt_cache_key: "thread",
		});
		const metadata = requireRecord(body.client_metadata, "metadata");
		expect(parseTurnMetadata(metadata)).toMatchObject({
			sampling_request_id: expect.any(String),
			predecessor_response_ids: [],
		});
		expect(JSON.parse(headers.get("x-codex-turn-metadata") ?? "null")).not.toHaveProperty("sampling_request_id");
		expect(metadata).not.toHaveProperty("x-codex-ws-stream-request-start-ms");
	});

	it("keeps explicit cache controls, limits include to Codex fields and omits disabled cache and summary fields", async () => {
		const fetch = captureFetch();
		const model = gateway({ preferWebsockets: false });
		const options = {
			apiKey: "test",
			fetch,
			sessionId: "thread",
			promptCacheKey: "shared",
			promptCache: { mode: "implicit", ttl: "12h" },
		} as const;
		await streamSimple(model, createCodexTestContext(), {
			...options,
			include: ["message.output_text.logprobs", "reasoning.encrypted_content"],
			hideThinkingSummary: true,
		}).result();
		await streamSimple(model, createCodexTestContext(), {
			...options,
			cacheRetention: "none",
			forceReasoningOff: true,
		}).result();
		const [{ body }, { body: disabled }] = fetch.requests;
		expect(body).toMatchObject({
			prompt_cache_key: "shared",
			prompt_cache_options: { ttl: "12h" },
			include: ["reasoning.encrypted_content"],
		});
		expect(body.reasoning).not.toHaveProperty("summary");
		expect(body).not.toHaveProperty("stream_options");
		expect(disabled).not.toHaveProperty("prompt_cache_key");
		expect(disabled).not.toHaveProperty("prompt_cache_options");
		expect(disabled.reasoning).toMatchObject({ effort: "low" });
	});

	it.each([
		["https://gateway.example", "https://gateway.example/responses"],
		["https://gateway.example/v1///", "https://gateway.example/v1/responses"],
		["https://gateway.example/v1/responses", "https://gateway.example/v1/responses/responses"],
		["", `${CHATGPT_BACKEND}/codex/responses`],
	])("uses %s as the whole provider prefix for SSE", async (baseUrl, url) => {
		const fetch = captureFetch();
		await stream(gateway({ baseUrl, preferWebsockets: false }), createCodexTestContext(), {
			apiKey: "test",
			fetch,
		}).result();
		expect(fetch.requests.map(request => request.url)).toEqual([url]);
	});

	it("keeps OpenAI-only fields off a custom provider using the same base URL", async () => {
		const fetch = captureFetch();
		await withEnv(
			{ OPENAI_ORGANIZATION: "demo", OPENAI_PROJECT: "example", PI_CODEX_CONCURRENT_SUMMARIES: "1" },
			async () => {
				for (const provider of ["openai", "workbench"]) {
					await stream(gateway({ provider, preferWebsockets: false }), createCodexTestContext(), {
						apiKey: "test",
						sessionId: "wire",
						fetch,
						include: ["output.encrypted_content"],
					}).result();
				}
			},
		);
		const [native, custom] = fetch.requests;
		expect(native.headers.get("openai-project")).toBe("example");
		expect(native.body.include).toEqual(["reasoning.encrypted_content", "output.encrypted_content"]);
		expect(native.body.input).toMatchObject([
			{ internal_chat_message_metadata_passthrough: { content_item_kinds: ["model.base_instructions"] } },
			{ internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.text"] } },
		]);
		for (const key of ["version", "openai-project", "openai-organization"])
			expect(custom.headers.has(key)).toBe(false);
		expect(custom.body).not.toHaveProperty("stream_options");
		expect(custom.body.include).toEqual(["reasoning.encrypted_content"]);
		const turn = parseTurnMetadata(requireRecord(custom.body.client_metadata, "custom"));
		expect(turn).not.toHaveProperty("sampling_request_id");
		expect(turn).not.toHaveProperty("predecessor_response_ids");
		const input = custom.body.input as Array<Record<string, unknown>>;
		expect(input[0].id).toMatch(/^msg_[a-f0-9-]{14}5/);
		expect(input[1].id).toMatch(/^msg_[a-f0-9-]{14}7/);
		for (const item of input) expect(item).not.toHaveProperty("internal_chat_message_metadata_passthrough");
	});

	it("classifies actual developer and image content without manufacturing wrapper messages", async () => {
		const fetch = captureFetch();
		const model = gateway({ provider: "openai", preferWebsockets: false, input: ["text", "image"] });
		await stream(
			model,
			{
				systemPrompt: ["base", "additional"],
				messages: [
					{
						role: "user",
						timestamp: 1,
						content: [
							{
								type: "image",
								mimeType: "image/png",
								data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
							},
							{ type: "text", text: "describe" },
						],
					},
				],
			},
			{ apiKey: "test", fetch },
		).result();
		const [{ body, headers }] = fetch.requests;
		const namespace = Bun.randomUUIDv5(headers.get("thread-id")!, "oid");
		if (!Array.isArray(body.input)) throw new Error("Expected Responses input items");
		expectBaseInstructions(body.input[0], namespace, "base");
		expect(body.input).toMatchObject([
			{ internal_chat_message_metadata_passthrough: { content_item_kinds: ["model.base_instructions"] } },
			{
				role: "developer",
				id: expect.stringMatching(/^msg_[a-f0-9-]{14}7/),
				internal_chat_message_metadata_passthrough: { content_item_kinds: ["generic.developer_instructions"] },
			},
			{
				role: "user",
				internal_chat_message_metadata_passthrough: { content_item_kinds: ["user.image", "user.text"] },
			},
		]);
	});

	it("projects native history for the recipient without mutating the saved items", async () => {
		const fetch = captureFetch();
		const kinds = { content_item_kinds: ["user.image"] };
		const items = [
			{
				type: "message",
				role: "user",
				id: "msg_saved",
				content: [{ type: "input_image", detail: "low", image_url: "data:image/png;base64,AA==" }],
				internal_chat_message_metadata_passthrough: kinds,
				created_by: null,
			},
			{ type: "reasoning", id: "rs_saved", encrypted_content: "reasoning", summary: [] },
			{
				type: "function_call",
				id: "fc_saved",
				call_id: "call_1",
				arguments: "{}",
				name: "read",
				encrypted_function_args: "args",
				status: "completed",
			},
			{
				type: "function_call_output",
				call_id: "call_1",
				id: "unprefixed",
				output: "done",
				encrypted_content: "result",
			},
		];
		const before = structuredClone(items);
		for (const provider of ["openai", "workbench"]) {
			const model = gateway({ provider, preferWebsockets: false, input: ["text", "image"] });
			await stream(
				model,
				{
					messages: [
						{
							role: "user",
							content: "history",
							timestamp: 1,
							providerPayload: { type: "openaiResponsesHistory", provider, items },
						},
					],
				},
				{ apiKey: "test", fetch, responsesLite: true },
			).result();
		}
		const [native, custom] = fetch.requests.map(request => request.body.input as Array<Record<string, unknown>>);
		expect(native[0]).toMatchObject({ id: "msg_saved", internal_chat_message_metadata_passthrough: kinds });
		expect(native[0]).not.toHaveProperty("created_by");
		expect(native[2].encrypted_function_args).toBe("args");
		expect(native[3].encrypted_content).toBe("result");
		expect(custom[0]).not.toHaveProperty("internal_chat_message_metadata_passthrough");
		expect(custom[0]).not.toHaveProperty("content.0.detail");
		expect(custom[1]).toMatchObject({ id: "rs_saved", encrypted_content: "reasoning" });
		expect(custom[2]).toMatchObject({ id: "fc_saved", status: "completed" });
		expect(custom[2]).not.toHaveProperty("encrypted_function_args");
		expect(custom[3]).not.toHaveProperty("id");
		expect(custom[3]).not.toHaveProperty("encrypted_content");
		expect(items).toEqual(before);
	});

	it("uses thread identity for prefix IDs and keeps same-timestamp messages distinct on replay", async () => {
		const fetch = captureFetch();
		const model = gateway({ provider: "openai-codex", preferWebsockets: false });
		using options = wsSession("thread-A", { fetch, responsesLite: true, promptCacheKey: "family" });
		const context = createCodexTestContext("again");
		context.messages.push({ ...context.messages[0] });
		context.tools = [{ name: "lookup", description: "Search", parameters: type({ query: "string" }) }];
		for (const sessionId of ["thread-A", "thread-A", "thread-B"]) {
			await stream(
				model,
				{ ...context, messages: structuredClone(context.messages) },
				{ ...options, sessionId },
			).result();
		}
		const [first, replay, fork] = fetch.requests.map(({ body }) => body.input as Array<Record<string, unknown>>);
		const namespace = Bun.randomUUIDv5("thread-A", "oid");
		expect(first[0].id).toBe(`at_${Bun.randomUUIDv5(JSON.stringify(first[0].tools), namespace)}`);
		expectBaseInstructions(first[1], namespace, context.systemPrompt![0]);
		expect(first[2].id).not.toEqual(first[3].id);
		const repeatedTurn = requireRecord(fetch.requests[1].body.client_metadata, "repeated turn").turn_id;
		expect(repeatedTurn).not.toBe(requireRecord(fetch.requests[0].body.client_metadata, "first turn").turn_id);
		expect(replay).toEqual(
			first.map(item =>
				item.role === "user"
					? {
							...item,
							internal_chat_message_metadata_passthrough: {
								...requireRecord(item.internal_chat_message_metadata_passthrough, "history"),
								turn_id: repeatedTurn,
							},
						}
					: item,
			),
		);
		expect(fork[0].id).not.toEqual(first[0].id);
		expect(fork[1].id).not.toEqual(first[1].id);
	});

	it("retains original input and tool turns, producer times and Lite provenance across a cold fork", async () => {
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const fetch = captureFetch(() => {
			const events = codexResponseEvents({ text: "answer" });
			const event = events.find(entry => entry.type === "response.output_item.done")!;
			requireRecord(event.item, "assistant").internal_chat_message_metadata_passthrough = {
				create_time: 124.56789,
				content_token_count: 99,
				cell_id: "untrusted",
				executed_tool_calls: [{ name: "not-executed" }],
				tool_calls_complete: true,
			};
			return sseResponse(toSse(events));
		});
		using options = wsSession("first", { apiKey: "test", fetch, reasoning: "low" });
		const initial: Context = {
			systemPrompt: ["base", "instruction"],
			messages: [{ role: "user", timestamp: 123456, content: "first" }],
		};
		const reply = await stream(model, initial, options).result();
		expect(reply.stopReason).toBe("stop");
		const { body: first } = fetch.requests[0];
		const turn = requireRecord(first.client_metadata, "first").turn_id;
		expect(turn).toBeString();
		const parts = (body: Record<string, unknown>) =>
			(body.input as Record<string, unknown>[]).map(item => item.internal_chat_message_metadata_passthrough);
		expect(parts(first)).toEqual([
			{
				content_item_kinds: ["model.base_instructions"],
				content_item_metadata: [{ provenance: { type: "harness", hook: false } }],
			},
			{
				turn_id: turn,
				create_time: 123.456,
				content_item_kinds: ["generic.developer_instructions"],
				content_item_metadata: [
					{ provenance: { type: "developer_instructions", from_additional_requirements: false } },
				],
			},
			{
				turn_id: turn,
				create_time: 123.456,
				content_item_kinds: ["user.text"],
				content_item_metadata: [{ provenance: { type: "user" } }],
			},
		]);
		const history = structuredClone(initial);
		history.messages.push(structuredClone(reply), { role: "user", content: "next", timestamp: 125000 });
		using fork = wsSession("fork", { apiKey: "test", fetch, reasoning: "low" });
		await stream(model, history, fork).result();
		const { body: second } = fetch.requests[1];
		const next = requireRecord(second.client_metadata, "second").turn_id;
		expect(next).not.toBe(turn);
		expect(parts(second).slice(0, 3)).toEqual(parts(first));
		expect(parts(second)[3]).toEqual({ turn_id: turn, create_time: 124.56789 });
		expect(parts(second)[4]).toMatchObject({ turn_id: next, create_time: 125 });
		expect(reply.providerPayload).toHaveProperty(
			"items.0.internal_chat_message_metadata_passthrough.content_token_count",
			99,
		);
		const tool = {
			...reply,
			providerPayload: undefined,
			content: [{ type: "toolCall" as const, name: "read", id: "call_1|fc_1", arguments: {} }],
		};
		const compact = await buildTransformedCodexRequestBody(
			model,
			{
				messages: [
					tool,
					{
						role: "toolResult",
						toolName: "read",
						toolCallId: "call_1|fc_1",
						isError: false,
						content: [{ type: "text", text: "ok" }],
						timestamp: 125123,
					},
				],
			},
			{ reasoning: "low", sessionId: "branch" },
		);
		expect(compact.input?.find(item => item.type === "function_call_output")).toMatchObject({
			id: expect.stringMatching(/^fco_/),
			internal_chat_message_metadata_passthrough: { turn_id: turn, create_time: 125.123 },
		});
	});

	it("keeps only replayable item fields and never sends per-part sources outside Lite", async () => {
		const metadata = {
			turn_id: "original",
			create_time: 7.125,
			content_item_kinds: ["user.text"],
			content_item_metadata: [{ provenance: { type: "user", extra: "drop" }, telemetry: 1 }],
			content_token_count: 4,
			cell_id: "drop",
			tool_calls_complete: true,
			executed_tool_calls: [{ name: "drop" }],
		};
		const input = {
			type: "message",
			role: "user",
			id: "msg_saved",
			content: [{ type: "input_text", text: "saved" }],
			internal_chat_message_metadata_passthrough: metadata,
		};
		for (const responsesLite of [true, false]) {
			const model = gateway({ id: "gpt-6.3-astra", provider: "openai" });
			const body = await buildTransformedCodexRequestBody(
				model,
				{
					messages: [
						{
							role: "user",
							content: "saved",
							timestamp: 500,
							providerPayload: { type: "openaiResponsesHistory", items: [input] },
						},
					],
				},
				{ responsesLite, reasoning: "low" },
			);
			expect(body.input?.[0].internal_chat_message_metadata_passthrough).toEqual({
				turn_id: "original",
				create_time: 7.125,
				content_item_kinds: ["user.text"],
				...(responsesLite && { content_item_metadata: [{ provenance: { type: "user" } }] }),
			});
		}
		expect(input.internal_chat_message_metadata_passthrough.executed_tool_calls[0].name).toBe("drop");
	});

	it("keeps one sampling ID across credentials but not across distinct generations", async () => {
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const fetch = captureFetch((_req, i) =>
			i === 0
				? Response.json({ error: { message: "unauthorized" } }, { status: 401 })
				: sseResponse(toSse(codexResponseEvents({ text: "accepted" }))),
		);
		using options = wsSession("rotate", { fetch, reasoning: "low" });
		const context = createCodexTestContext();
		const reply = await streamSimple(model, context, {
			fetch,
			sessionId: options.sessionId,
			providerSessionState: options.providerSessionState,
			reasoning: Effort.Low,
			apiKey: ctx => (ctx.error ? "next" : "initial"),
		}).result();
		expect(reply.stopReason).toBe("stop");
		await stream(model, nextTurn(context, reply, "again"), options).result();
		const turns = fetch.requests.map(req => parseTurnMetadata(requireRecord(req.body.client_metadata, "turn")));
		expect(turns).toHaveLength(3);
		expect(turns[0].sampling_request_id).toBeString();
		expect(turns[1].sampling_request_id).toBe(turns[0].sampling_request_id);
		expect(turns[1].turn_id).toBe(turns[0].turn_id);
		expect(turns[2].sampling_request_id).not.toBe(turns[1].sampling_request_id);
		expect(turns[2].turn_id).not.toBe(turns[1].turn_id);
	});

	it.each([false, true])(
		"does not trust a predecessor after completed partial output (automatic retry: %p)",
		async automatic => {
			const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
			const id = (i: number) => `resp_${String(i).padStart(32, "0")}`;
			const fetch = captureFetch((_req, i) =>
				sseResponse(
					toSse(
						i === 1
							? [
									{
										type: "response.output_item.done",
										item: { type: "web_search_call", id: "ws_partial", status: "completed" },
									},
									{
										type: "error",
										code: "model_error",
										message: "An error occurred while processing your request. You can retry your request.",
									},
								]
							: codexResponseEvents({ text: "accepted", responseId: id(i) }),
					),
				),
			);
			using options = wsSession("partial", {
				fetch,
				apiKey: "test",
				reasoning: "low",
				maxHttpAttempts: automatic ? 2 : 1,
				onPayload: payload => structuredClone(payload),
			});
			const context = createCodexTestContext();
			context.messages.push(await stream(model, context, options).result());
			context.messages.push({
				role: "user",
				timestamp: 8,
				attribution: "agent",
				content: "report",
				codexMail: {
					id: "report",
					responseId: id(8),
					threadId: "partial",
					provider: model.provider,
					native: { id: `amsg_${Bun.randomUUIDv7()}`, author: "/root/peer", recipient: "/root" },
				},
			});
			let reply = await stream(model, context, options).result();
			if (!automatic) {
				expect(reply).toMatchObject({ stopReason: "error", codexPartialOutput: true });
				context.messages.push(reply);
				reply = await stream(model, context, options).result();
			}
			expect(reply.stopReason).toBe("stop");
			expect(reply.providerPayload).toMatchObject({ codexConsumedMail: ["report"] });
			context.messages.push(reply);
			await stream(model, context, options).result();
			const turns = fetch.requests.map(req => parseTurnMetadata(requireRecord(req.body.client_metadata, "turn")));
			expect(turns[1].predecessor_response_ids).toEqual([id(0), id(8)]);
			expect(turns[2]).not.toHaveProperty("predecessor_response_ids");
			if (automatic) expect(turns[2].sampling_request_id).toBe(turns[1].sampling_request_id);
			expect(turns[3].predecessor_response_ids).toEqual([id(2)]);
		},
	);

	it("reports the prior accepted sample only within the same turn, never the warmup or an unknown response ID", async () => {
		const fetch = captureFetch();
		using options = wsSession("sampling", { fetch });
		const model = gateway({ provider: "openai", preferWebsockets: false });
		const context = createCodexTestContext();
		const reply = await stream(model, context, options).result();
		const id = `resp_${"a".repeat(32)}`;
		for (const responseId of [id, "resp_unknown"]) {
			await stream(model, { messages: [...context.messages, { ...reply, responseId }] }, options).result();
		}
		await stream(model, nextTurn(context, { ...reply, responseId: id }, "new user turn"), options).result();
		const turns = fetch.requests.map(({ body }) => parseTurnMetadata(requireRecord(body.client_metadata, "turn")));
		expect(turns[1].predecessor_response_ids).toEqual([id]);
		expect(turns[1].sampling_request_id).not.toBe(turns[0].sampling_request_id);
		expect(turns[1].turn_id).toBe(turns[0].turn_id);
		expect(turns[2]).not.toHaveProperty("predecessor_response_ids");
		expect(turns[3].predecessor_response_ids).toEqual([]);
		expect(turns[3].turn_id).not.toBe(turns[0].turn_id);
	});

	it("reports matched mail newest first, retaining it across errors and steered continuations but not completions", async () => {
		const responseId = (n: number) => `resp_${n.toString(16).padStart(32, "0")}`;
		const fetch = captureFetch((_request, index) => {
			if (index === 1) return new Response("bad request", { status: 400 });
			return sseResponse(
				toSse(
					codexResponseEvents({
						text: "reply",
						responseId: responseId(index),
						response:
							index === 2 ? { status: "incomplete", incomplete_details: { reason: "steered" } } : undefined,
					}),
				),
			);
		});
		using options = wsSession("recipient", { fetch, apiKey: "test", reasoning: "low", maxHttpAttempts: 1 });
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const context = createCodexTestContext();
		const mail = (id: string, source?: string, threadId = options.sessionId): UserMessage => ({
			role: "user",
			timestamp: 1,
			content: "report",
			attribution: "agent",
			codexMail: { id, responseId: source, threadId, provider: model.provider },
		});
		const one = `resp_${"a".repeat(48)}`;
		const two = `resp_${"b".repeat(50)}`;
		const sample = async () => {
			const result = await stream(model, context, options).result();
			context.messages.push(result);
			const request = fetch.requests.at(-1)!;
			expect(JSON.parse(request.headers.get("x-codex-turn-metadata")!)).not.toHaveProperty(
				"predecessor_response_ids",
			);
			return parseTurnMetadata(requireRecord(request.body.client_metadata, "mail"));
		};
		expect((await sample()).predecessor_response_ids).toEqual([]);
		context.messages.push(
			mail("a", one),
			mail("b", two),
			mail("c", one),
			mail("d", responseId(0)),
			mail("foreign", undefined, "other"),
		);
		for (const prev of [0, 0, 2]) {
			const turn = await sample();
			expect(turn.predecessor_response_ids).toEqual(
				prev === 0 ? [responseId(0), one, two] : [responseId(2), responseId(0), one, two],
			);
		}
		expect((await sample()).predecessor_response_ids).toEqual([responseId(3)]);
		context.messages.push(mail("f", one), mail("g", "resp_invalid"));
		expect(await sample()).not.toHaveProperty("predecessor_response_ids");
		expect((await sample()).predecessor_response_ids).toEqual([responseId(5)]);
		const wake = mail("wake", two);
		wake.codexMail!.startsTurn = true;
		context.messages.push(wake);
		expect((await sample()).predecessor_response_ids).toEqual([two]);
	});

	it.each([false, true])(
		"consumes only mail surviving replacement and filtering on the actual request (WS=%s)",
		async preferWebsockets => {
			const id = (n: number) => `resp_${n.toString(16).padStart(32, "0")}`;
			const fetch = captureFetch((_request, index) =>
				sseResponse(toSse(codexResponseEvents({ text: "ok", responseId: id(index) }))),
			);
			const ws = installScriptedWebSocket((socket, _frame, index) =>
				socket.emitCodexResponse({ text: "ok", responseId: id(index), includeCreated: true }),
			);
			const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets });
			using options = wsSession("recipient", { apiKey: "test", fetch, reasoning: "low" });
			const context = createCodexTestContext();
			const input = (n: number): UserMessage => ({
				role: "user",
				timestamp: n,
				attribution: "agent",
				content: `report ${n}`,
				codexMail: {
					id: `mail-${n}`,
					provider: model.provider,
					threadId: "recipient",
					responseId: id(n),
					native: { id: `amsg_${Bun.randomUUIDv7()}`, author: `/root/sender${n}`, recipient: "/root" },
				},
			});
			const sample = async (rewrite = false) => {
				const reply = await stream(model, context, {
					...options,
					onPayload: rewrite
						? payload => {
								const body = requireRecord(payload, "request");
								const items = body.input as Record<string, unknown>[];
								items.find(item => item.author === "/root/sender10")!.content = [
									{ type: "input_text", text: "replaced" },
								];
								body.input = items.filter(item => item.author !== "/root/sender11");
							}
						: undefined,
				}).result();
				expect(reply.stopReason).toBe("stop");
				context.messages.push(reply);
				const body = preferWebsockets ? ws.requests.at(-1)! : fetch.requests.at(-1)!.body;
				return parseTurnMetadata(requireRecord(body.client_metadata, "metadata")).predecessor_response_ids;
			};
			await sample();
			context.messages.push(input(10), input(11), input(12));
			expect(await sample(true)).toEqual([id(0), id(12)]);
			if (preferWebsockets) expect(ws.requests[1].previous_response_id).toBe(id(0));
			expect(await sample()).toEqual([id(1), id(11), id(10)]);
			if (preferWebsockets) expect(ws.requests[2]).not.toHaveProperty("previous_response_id");
			expect(await sample()).toEqual([id(2)]);
		},
	);

	it("does not report mail omitted by normalization or replaced by native history", async () => {
		const model = gateway({ provider: "openai", id: "gpt-6.3-astra", preferWebsockets: false });
		const fetch = captureFetch();
		const context = createCodexTestContext();
		const mail = {
			id: "discarded",
			provider: model.provider,
			threadId: "thread",
			responseId: `resp_${"a".repeat(32)}`,
		};
		context.messages.push(
			{ role: "user", timestamp: 2, content: "   ", codexMail: mail },
			{
				role: "user",
				timestamp: 3,
				content: "replaced",
				codexMail: { ...mail, id: "other" },
				providerPayload: {
					type: "openaiResponsesHistory",
					provider: model.provider,
					items: [{ type: "message", role: "user", content: "different" }],
				},
			},
		);
		const reply = await stream(model, context, {
			apiKey: "test",
			sessionId: "thread",
			fetch,
			reasoning: "low",
		}).result();
		expect(
			parseTurnMetadata(requireRecord(fetch.requests[0].body.client_metadata, "metadata")).predecessor_response_ids,
		).toEqual([]);
		expect(reply.providerPayload).not.toHaveProperty("codexConsumedMail");
	});

	it("sends only host-provided country codes on authenticated Codex backend requests", async () => {
		const fetch = captureFetch();
		const model = gateway({ provider: "openai-codex", baseUrl: `${CHATGPT_BACKEND}/codex`, preferWebsockets: false });
		using options = wsSession("country", { fetch });
		for (const requestCountry of [" us ", "XX", undefined]) {
			await stream(model, createCodexTestContext(), { ...options, providerOptions: { requestCountry } }).result();
		}
		const invalid = await stream(model, createCodexTestContext(), {
			...options,
			providerOptions: { requestCountry: "USA" },
		}).result();
		expect(invalid.stopReason).toBe("error");
		expect(invalid.errorMessage).toContain("requestCountry");
		await stream({ ...model, baseUrl: endpoint }, createCodexTestContext(), {
			...options,
			providerOptions: { requestCountry: "US" },
		}).result();
		await stream(model, createCodexTestContext(), {
			...options,
			apiKey: "test",
			providerOptions: { requestCountry: "US" },
		}).result();
		expect(fetch.requests.map(({ body }) => body.request_country)).toEqual([
			"US",
			null,
			undefined,
			undefined,
			undefined,
		]);
	});

	it("uses OMP headers and the unmodified base prompt unless gateway identity is explicitly enabled", async () => {
		const fetch = captureFetch();
		const context: Context = { ...createCodexTestContext(), systemPrompt: ["first\nline two {{ raw }}", "extra"] };
		for (const strictMode of [undefined, true]) {
			const model = gateway({
				strictMode,
				preferWebsockets: false,
				headers: { "user-agent": "ignored", originator: "ignored" },
			});
			await stream(model, context, { apiKey: "test", fetch }).result();
		}
		const [standard, strict] = fetch.requests;
		expect(standard.headers.get("user-agent")).toBe(USER_AGENT);
		expect(standard.headers.get("originator")).toBe("omp");
		expect(standard.body.client_metadata).toMatchObject({ originator: "omp" });
		expect(strict.headers.get("user-agent")).toStartWith("codex_cli_rs/");
		expect(strict.headers.get("originator")).toBe("codex_cli_rs");
		expect(strict.body.client_metadata).toMatchObject({ originator: "codex_cli_rs" });
		for (const request of [standard, strict]) {
			if (!Array.isArray(request.body.input)) throw new Error("Expected gateway input");
			const [base, extra] = request.body.input;
			const namespace = Bun.randomUUIDv5(request.headers.get("thread-id")!, "oid");
			const text = context.systemPrompt![0];
			if (request === standard) expectBaseInstructions(base, namespace, text);
			else {
				const block = requireRecord(base, "base instructions");
				expect(block.content).toEqual([
					{
						type: "input_text",
						text: expect.stringMatching(/^You are Codex,[^\n]+\n\n---\n\nfirst\nline two \{\{ raw \}\}$/),
					},
				]);
			}
			expect(extra).toMatchObject({ role: "developer", content: [{ type: "input_text", text: "extra" }] });
		}
	});

	it("does not introduce a base instruction for a strict gateway without a system prompt", async () => {
		const fetch = captureFetch();
		await stream(
			gateway({ strictMode: true, preferWebsockets: false }),
			{ messages: createCodexTestContext().messages },
			{ apiKey: "test", fetch },
		).result();
		expect(fetch.requests[0].body.input).toEqual([expect.objectContaining({ role: "user" })]);
	});

	it("rebuilds the original developer prefix on a switch from strict to OMP within one session", async () => {
		const ws = installScriptedWebSocket();
		using options = wsSession("gateway-identity-switch");
		const strict = gateway({ strictMode: true });
		const standard = gateway({ strictMode: false });
		const context = createCodexTestContext();
		const first = await stream(strict, context, options).result();
		await stream(standard, nextTurn(context, first, "continue"), options).result();
		expect(ws.headers(0)?.originator).toBe("codex_cli_rs");
		expect(ws.headers(1)?.originator).toBe("omp");
		expect(ws.headers(1)?.["user-agent"]).toBe(USER_AGENT);
		expect(ws.requests[1]).not.toHaveProperty("previous_response_id");
		expect(ws.requests[1].client_metadata).toMatchObject({ originator: "omp" });
		const input = ws.requests[1].input;
		if (!Array.isArray(input)) throw new Error("Expected Responses input items");
		expect(input[0]).toMatchObject({
			role: "developer",
			content: [{ type: "input_text", text: context.systemPrompt![0] }],
		});
	});

	it("keeps each adapter's connection and continuation independent even at the same endpoint", async () => {
		const ws = installScriptedWebSocket();
		using options = wsSession("same-session");
		const model = gateway({ baseUrl: `${endpoint}/codex`, strictMode: true });
		const original = createCodexTestModel(endpoint, {
			id: model.id,
			provider: model.provider,
			compat: { extraBody: { gateway_route: "unexpected" } },
		});
		const context = createCodexTestContext();
		const native = await stream(original, context, options).result();
		const copy = await stream(model, context, options).result();
		expect([native.api, copy.api]).toEqual(["openai-codex-responses", "codex-compatible-responses"]);
		expect(ws.sockets.map(socket => new URL(socket.url).pathname)).toEqual([
			"/backend-api/codex/responses",
			"/backend-api/codex/responses",
		]);
		expect(ws.headers(0)?.originator).toBe("omp");
		expect(ws.headers(1)?.originator).toBe("codex_cli_rs");
		expect(ws.requests[0]).not.toHaveProperty("gateway_route");
		expect(ws.requests[1]).toMatchObject({ gateway_route: "local", type: "response.create" });
		expect(ws.requests[1]).not.toHaveProperty("previous_response_id");
		await stream(model, nextTurn(context, copy, "continue"), options).result();
		await stream(original, nextTurn(context, native, "continue"), options).result();
		expect(ws.sockets).toHaveLength(2);
		expect(ws.requests.slice(2).map(frame => frame.previous_response_id)).toEqual(["resp_2", "resp_1"]);
		expect(getProviderDetails({ model, ...options }).fields).toContainEqual({
			label: "Reuse",
			value: "append enabled",
		});
	});

	it("prewarms with resolved client headers, then reconnects on organization change rather than reusing the old delta", async () => {
		await withEnv({ OPENAI_ORGANIZATION: undefined, OPENAI_PROJECT: undefined }, async () => {
			const ws = installScriptedWebSocket((socket, frame, index) => {
				if (frame.generate === false)
					socket.sendJson({ type: "response.completed", response: { id: "resp_warm", output: [] } });
				else replyWithAnswer(socket, frame, index);
			});
			using options = wsSession("gateway-prewarm", { reasoning: "high" });
			let org = "first";
			const model = gateway({
				provider: "openai",
				strictMode: true,
				resolveHeaders: async () => ({ "OpenAI-Organization": org }),
			});
			const context = createCodexTestContext();
			await prewarmOpenAICodexResponses(model, { ...options, prefix: context });
			expect(ws.headers()).toMatchObject({
				"openai-organization": org,
				originator: "codex_cli_rs",
				version: "0.180.0",
			});
			expect(ws.headers()).not.toHaveProperty("openai-project");
			const prewarm = JSON.parse(ws.headers()?.["x-codex-turn-metadata"] ?? "null");
			expect(prewarm).toMatchObject({
				request_kind: "prewarm",
				reasoning_effort: "high",
				turn_id: "",
				window_id: "gateway-prewarm:0",
				window_number: 0,
			});
			const first = await stream(model, context, options).result();
			expect(ws.sockets).toHaveLength(1);
			const [warm, request] = ws.requests;
			expect(warm).toMatchObject({ type: "response.create", generate: false, gateway_route: "local" });
			expect(warm.input).toEqual([expect.objectContaining({ role: "developer" })]);
			expect(parseTurnMetadata(requireRecord(warm.client_metadata, "warm"))).toEqual(prewarm);
			expect(request).not.toHaveProperty("generate");
			expect(request.previous_response_id).toBe("resp_warm");
			expect(request.input).toEqual([expect.objectContaining({ type: "message", role: "user" })]);
			const firstTurn = requireRecord(request.client_metadata, "metadata");
			expect(firstTurn["x-codex-ws-stream-request-start-ms"]).toMatch(/^\d+$/);
			expect(firstTurn.turn_id).not.toBe(prewarm.turn_id);
			expect(JSON.parse(String(firstTurn["x-codex-turn-metadata"]))).toMatchObject({
				request_kind: "turn",
				reasoning_effort: "high",
				context_window_id: prewarm.context_window_id,
				root_turn_id: firstTurn.turn_id,
			});
			org = "second";
			await stream(model, nextTurn(context, first, "continue"), options).result();
			expect(ws.headers(1)?.["openai-organization"]).toBe(org);
			expect(ws.requests[2]).not.toHaveProperty("previous_response_id");
			expect(JSON.stringify(ws.requests[2]?.input)).toContain("Say hello");
		});
	});

	it("shares an in-flight Lite prewarm and does not send or replay the user turn until completion", async () => {
		const waiting = Promise.withResolvers<MockWebSocket>();
		const ws = installScriptedWebSocket((socket, frame, index) => {
			if (frame.generate === false) waiting.resolve(socket);
			else replyWithAnswer(socket, frame, index);
		});
		const firstTurnStarting = Promise.withResolvers<void>();
		let headerReads = 0;
		const model = gateway({
			resolveHeaders: async () => {
				if (++headerReads === 2) firstTurnStarting.resolve();
				return {};
			},
		});
		using options = wsSession("warm-race", { responsesLite: true });
		const context = createCodexTestContext();
		const warm = prewarmOpenAICodexResponses(model, { ...options, prefix: context });
		const joined = prewarmOpenAICodexResponses(model, options);
		const socket = await waiting.promise;
		const result = stream(model, context, options).result();
		socket.sendJson({ type: "response.created", response: { id: "resp_cache" } });
		await firstTurnStarting.promise;
		expect(ws.requests).toHaveLength(1);
		socket.sendJson({ type: "response.done", response: { id: "resp_cache", status: "completed", output: [] } });
		await Promise.all([warm, joined]);
		expect((await result).stopReason).toBe("stop");
		await prewarmOpenAICodexResponses(model, options);
		expect(ws.requests).toHaveLength(2);
		expect(ws.requests[0]).toMatchObject({
			generate: false,
			parallel_tool_calls: false,
			reasoning: { context: "all_turns" },
			client_metadata: { ws_request_header_x_openai_internal_codex_responses_lite: "true" },
		});
		expect(ws.requests[0].input).toEqual([expect.objectContaining({ type: "message", role: "developer" })]);
		expect(ws.requests[1].previous_response_id).toBe("resp_cache");
	});

	it.each(["reject", "abort", "unexpected-output"])(
		"recovers from a %s prewarm with a fresh full WebSocket turn",
		async failure => {
			const controller = new AbortController();
			const ws = installScriptedWebSocket((socket, frame, index) => {
				if (frame.generate !== false || failure === "unexpected-output")
					return replyWithAnswer(socket, frame, index);
				if (failure === "abort") controller.abort();
				else socket.sendJson({ type: "error", error: { message: "unsupported generate" } });
			});
			using options = wsSession("failed-warmup");
			const model = gateway();
			const context = createCodexTestContext();
			await expect(
				prewarmOpenAICodexResponses(model, { ...options, prefix: context, signal: controller.signal }),
			).rejects.toThrow();
			expect((await stream(model, context, options).result()).stopReason).toBe("stop");
			expect(ws.sockets).toHaveLength(2);
			expect(ws.sockets[0].readyState).toBe(MockWebSocket.CLOSED);
			expect(ws.requests[1]).not.toHaveProperty("generate");
			expect(ws.requests[1]).not.toHaveProperty("previous_response_id");
			expect(ws.requests[1].input).toEqual([
				expect.objectContaining({ role: "developer" }),
				expect.objectContaining({ role: "user" }),
			]);
		},
	);

	it("uses and releases an explicitly enabled one-shot WebSocket without a provider session pool", async () => {
		const ws = installScriptedWebSocket();
		const fetch = captureFetch();
		const reply = await stream(gateway({ id: "gpt-6.3-astra" }), createCodexTestContext(), {
			apiKey: "test",
			fetch,
			reasoning: "low",
		}).result();
		expect(reply.stopReason).toBe("stop");
		expect(ws.requests).toHaveLength(1);
		expect(ws.sockets[0].readyState).toBe(MockWebSocket.CLOSED);
		expect(fetch.requests).toHaveLength(0);
	});

	it("defaults pooled gateway turns to SSE and skips prewarming unless opted in", async () => {
		const ws = installScriptedWebSocket(replyWithAnswer);
		const fetch = captureFetch();
		const model = gateway({ preferWebsockets: undefined });
		using options = wsSession("gateway-auto", { fetch, apiKey: "test" });
		await withEnv({ PI_CODEX_WEBSOCKET: undefined }, async () => {
			await prewarmOpenAICodexResponses(model, options);
			const reply = await stream(model, createCodexTestContext(), options).result();
			expect(reply.stopReason).toBe("stop");
			expect(ws.sockets).toHaveLength(0);
			expect(fetch.requests.map(request => request.url)).toEqual([`${endpoint}/responses`]);
		});
	});

	it.each(["request", "environment"])("honors gateway WebSocket opt-in via %s", async source => {
		const ws = installScriptedWebSocket(replyWithAnswer);
		const model = gateway({ preferWebsockets: undefined });
		using options = wsSession("gateway-opt-in", { preferWebsockets: source === "request" ? true : undefined });
		await withEnv({ PI_CODEX_WEBSOCKET: source === "environment" ? "1" : undefined }, async () => {
			const reply = await stream(model, createCodexTestContext(), options).result();
			expect(reply.stopReason).toBe("stop");
			expect(ws.requests).toHaveLength(1);
		});
	});

	it("does not open a gateway socket on an explicit opt-out even when the environment prefers WS", async () => {
		const ws = installScriptedWebSocket(replyWithAnswer);
		const fetch = captureFetch();
		using options = wsSession("gateway-sse", { fetch, apiKey: "test", reasoning: "low" });
		await withEnv({ PI_CODEX_WEBSOCKET: "1" }, async () => {
			for (const preferWebsockets of [true, false]) {
				const model = gateway({ id: "gpt-6.3-astra", preferWebsockets });
				const turn = { ...options, preferWebsockets: !preferWebsockets };
				await prewarmOpenAICodexResponses(model, turn);
				const reply = await stream(model, createCodexTestContext(), turn).result();
				expect(reply.stopReason).toBe("stop");
			}
		});
		expect(ws.sockets).toHaveLength(0);
		expect(fetch.requests.map(request => request.url)).toEqual([`${endpoint}/responses`, `${endpoint}/responses`]);
	});

	it("replays the full prefix if the first turn changes cache identity and never warms over SSE", async () => {
		const ws = installScriptedWebSocket((socket, frame, index) => {
			if (frame.generate === false) socket.sendJson({ type: "response.completed", response: { id: "old_route" } });
			else replyWithAnswer(socket, frame, index);
		});
		const fetch = captureFetch();
		using options = wsSession("new-cache", { fetch });
		const model = gateway();
		const context = createCodexTestContext();
		await prewarmOpenAICodexResponses(model, { ...options, preferWebsockets: false });
		expect(ws.sockets).toHaveLength(0);
		await prewarmOpenAICodexResponses(model, { ...options, prefix: context, promptCacheKey: "old-cache" });
		await stream(model, context, options).result();
		expect(fetch.requests).toHaveLength(0);
		expect(ws.requests[1]).not.toHaveProperty("previous_response_id");
		expect(ws.requests[1].prompt_cache_key).toBe("new-cache");
		expect(ws.requests[1].input).toEqual([
			expect.objectContaining({ role: "developer" }),
			expect.objectContaining({ role: "user" }),
		]);
	});

	it("advances the compatible window after compaction without abandoning its thread", async () => {
		const fetch = captureFetch();
		using options = wsSession("gateway-window", { fetch, preferWebsockets: false });
		const model = gateway();
		await stream(model, createCodexTestContext(), options).result();
		resetOpenAICodexHistoryAfterCompaction({
			...options,
			compaction: {
				operationId: "compact",
				phase: "standalone_turn",
				trigger: "manual",
				reason: "user_requested",
				strategy: "memento",
			},
		});
		await stream(model, createCodexTestContext("after compaction"), options).result();
		const turns = fetch.requests.map(({ headers }) => JSON.parse(headers.get("x-codex-turn-metadata") ?? "null"));
		expect(turns.map(turn => turn.window_id)).toEqual(["gateway-window:0", "gateway-window:1"]);
		expect(turns[1].context_window_id).not.toBe(turns[0].context_window_id);
		expect(turns[1].thread_id).toBe(turns[0].thread_id);
	});

	it("projects TUI identity, organization and thread consistently across a failed upgrade and SSE replay", async () => {
		const ws = installScriptedWebSocket(undefined, {
			onConnect(socket) {
				queueMicrotask(() => {
					socket.emit("error", new Event("error"));
					socket.readyState = MockWebSocket.CLOSED;
					socket.emit("close", new Event("close"));
				});
				return false;
			},
		});
		const fetch = captureFetch();
		using options = wsSession("gw-replay", { fetch, apiKey: "test-key", responsesLite: true });
		const model = gateway({
			provider: "openai",
			strictMode: true,
			headers: {
				"User-Agent": "ignored",
				Originator: "ignored",
				Version: "9",
				Authorization: "invalid",
				"x-oai-attestation": "invalid",
			},
		});
		const prev = setInteractiveHost(true);
		try {
			await withEnv(
				{
					TERM_PROGRAM: "Mock Console",
					TERM_PROGRAM_VERSION: "3.4",
					OPENAI_ORGANIZATION: "workbench",
					OPENAI_PROJECT: "test-project",
				},
				async () => {
					const reply = await stream(model, createCodexTestContext(), options).result();
					expect(reply.stopReason).toBe("stop");
				},
			);
		} finally {
			setInteractiveHost(prev);
		}
		const [{ headers, body, url }] = fetch.requests;
		expect(ws.sockets[0].url).toBe("ws://127.0.0.1:2455/backend-api/responses");
		expect(url).toBe(`${endpoint}/responses`);
		for (const sent of [new Headers(ws.headers()), headers]) {
			expect(sent.get("user-agent")).toMatch(
				/^codex-tui\/0\.180\.0 \(.+; .+\) Mock_Console\/3\.4 \(codex-tui; 0\.180\.0\)$/,
			);
			expect(sent.get("originator")).toBe("codex-tui");
			expect(sent.get("version")).toBe("0.180.0");
			expect(sent.get("openai-organization")).toBe("workbench");
			expect(sent.get("openai-project")).toBe("test-project");
			expect(sent.has("organization")).toBe(false);
			expect(sent.get("authorization")).toBe(`Bearer ${options.apiKey}`);
			expect(sent.has("x-oai-attestation")).toBe(false);
			expect(sent.has("x-codex-installation-id")).toBe(false);
			expect(sent.has("x-codex-routing-hint")).toBe(false);
			expect(sent.get("x-client-request-id")).toBe(sent.get("thread-id"));
			expect(sent.get("session-id")).toBe("gw-replay");
			expect(sent.get("x-codex-exclude")).toBe("tools,usage.attribution");
			expect(sent.get("x-codex-exclude-stream-fields")).toBe(
				"delta.sequence_number,reasoning.added.encrypted_content",
			);
			expect(sent.get("x-codex-beta-features")).toBe("remote_compaction_v2");
		}
		expect(ws.headers()?.["openai-beta"]).toBe("responses_websockets=2026-02-06");
		expect(ws.headers()).not.toHaveProperty("x-openai-internal-codex-responses-lite");
		expect(headers.has("openai-beta")).toBe(false);
		expect(headers.get("x-openai-internal-codex-responses-lite")).toBe("true");
		expect(headers.get("accept-encoding")).toBe("zstd,gzip");
		expect(body.gateway_route).toBe("local");
		expect(requireRecord(body.client_metadata, "client_metadata").originator).toBe("codex-tui");
	});

	it("does not send gateway body fields to the official endpoint or an installation header to a lookalike host", async () => {
		const fetch = captureFetch();
		for (const baseUrl of [CHATGPT_BACKEND, "https://chatgpt.com.example/backend-api"]) {
			await stream(gateway({ baseUrl, preferWebsockets: false }), createCodexTestContext(), {
				fetch,
				apiKey: "test",
			}).result();
		}
		const [official, custom] = fetch.requests;
		expect(official.body).not.toHaveProperty("gateway_route");
		expect(requireRecord(official.body.client_metadata, "metadata")["x-codex-installation-id"]).toBe(
			official.headers.get("x-codex-installation-id"),
		);
		expect(custom.headers.has("x-codex-installation-id")).toBe(false);
		expect(custom.body.gateway_route).toBe("local");
	});

	it("omits credentials and unconfigured organization/project fields on a keyless gateway", async () => {
		const fetch = captureFetch();
		await withEnv({ OPENAI_ORGANIZATION: "  ", OPENAI_PROJECT: undefined }, async () => {
			await stream(gateway({ preferWebsockets: false }), createCodexTestContext(), {
				apiKey: NO_AUTH_SENTINEL,
				fetch,
			}).result();
		});
		const [{ headers }] = fetch.requests;
		for (const name of ["authorization", "openai-organization", "openai-project"])
			expect(headers.has(name)).toBe(false);
	});

	it.each([
		"store",
		"generate",
		"previous_response_id",
		"client_metadata",
		"instructions",
		"access_programs",
		"request_country",
		"prompt_cache_options",
		"parallel_tool_calls",
	])("rejects an override of %s before dispatch", async key => {
		const fetch = captureFetch();
		const model = gateway({ compat: { extraBody: { [key]: "invalid" } } });
		const reply = await stream(model, createCodexTestContext(), { apiKey: "test", fetch }).result();
		expect(reply.stopReason).toBe("error");
		expect(reply.errorMessage).toContain(`compat.extraBody.${key}`);
		expect(fetch.requests).toHaveLength(0);
	});
});
