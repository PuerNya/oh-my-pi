import { describe, expect, it } from "bun:test";
import type { InputItem, RequestBody } from "@oh-my-pi/pi-ai/providers/openai-codex/request-transformer";
import { buildCodexCompatibleDeltaInput } from "@oh-my-pi/pi-ai/providers/openai-shared";
import { stream } from "@oh-my-pi/pi-ai/stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import {
	createCodexTestContext,
	installCodexTestHooks,
	installScriptedWebSocket,
	nextTurn,
	wsSession,
} from "./helpers/tai5";

installCodexTestHooks();

function gateway(route: string) {
	return buildModel({
		api: "codex-compatible-responses",
		id: "gpt-5.4-mini",
		name: "Gateway",
		provider: "workbench",
		baseUrl: "http://127.0.0.1:2455/backend-api",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
		preferWebsockets: true,
		serviceTiers: ["priority"],
		compat: { extraBody: { gateway_route: { region: route } } },
	});
}

describe("Codex-compatible WebSocket continuation", () => {
	it("chains an empty turn, appends only new input, then replays full history after a gateway change", async () => {
		const ws = installScriptedWebSocket();
		using options = wsSession("gateway-delta");
		const model = gateway("west");
		const initial = createCodexTestContext();
		const first = await stream(model, initial, options).result();
		const unchanged = { ...initial, messages: [...initial.messages, first] };
		const second = await stream(model, unchanged, options).result();
		expect(ws.requests[1]).toMatchObject({ previous_response_id: "resp_1", input: [] });
		const extended = nextTurn(unchanged, second, "continue");
		const third = await stream(model, extended, options).result();
		expect(ws.requests[2].previous_response_id).toBe("resp_2");
		expect(ws.requests[2].input).toEqual([expect.objectContaining({ role: "user", id: expect.any(String) })]);
		await stream(gateway("east"), nextTurn(extended, third, "again"), options).result();
		expect(ws.requests[3]).not.toHaveProperty("previous_response_id");
		expect(ws.requests[3].gateway_route).toEqual({ region: "east" });
		expect(ws.requests[3].input).toEqual(expect.arrayContaining(ws.requests[0].input as InputItem[]));
	});

	it("breaks the chain both entering and leaving priority service", async () => {
		const ws = installScriptedWebSocket();
		using options = wsSession("tier-delta");
		const model = gateway("west");
		const initial = createCodexTestContext();
		const first = await stream(model, initial, options).result();
		const priority = nextTurn(initial, first, "urgent");
		const second = await stream(model, priority, { ...options, serviceTier: "priority" }).result();
		await stream(model, nextTurn(priority, second, "continue"), options).result();
		expect(ws.requests.map(frame => frame.service_tier)).toEqual([undefined, "priority", undefined]);
		expect(ws.requests[1]).not.toHaveProperty("previous_response_id");
		expect(ws.requests[2]).not.toHaveProperty("previous_response_id");
		expect(ws.requests[2].input).toContainEqual(expect.objectContaining({ id: "msg_1", status: "completed" }));
	});
});

describe("Codex-compatible request prefix", () => {
	const previous = { model: "gateway", input: [{ type: "message", id: "user_1", role: "user" }] };
	const call = {
		type: "function_call",
		id: "fc_1",
		call_id: "call_1",
		name: "read",
		arguments: "{}",
		status: "completed",
	};
	const result = { type: "function_call_output", call_id: "call_1", output: "done" };

	it("ignores delivery controls and internal markers while retaining the appended result", () => {
		const current: RequestBody = {
			...previous,
			input: [
				...previous.input,
				{ ...call, internal_chat_message_metadata_passthrough: { turn_id: "new" } },
				result,
			],
			stream_options: { reasoning_summary_delivery: "sequential_cutoff" },
			client_metadata: { turn: "next" },
			access_programs: { cyber: "changed" },
			request_country: "US",
		};
		expect(buildCodexCompatibleDeltaInput(previous, [call], current)).toEqual([result]);
	});

	it("rejects shortened, replaced or reordered output and changed cache or tier properties", () => {
		const current = { ...previous, input: [...previous.input, call, result] };
		for (const output of [{ ...call, id: "fc_2" }, { ...call, status: "incomplete" }, result]) {
			expect(buildCodexCompatibleDeltaInput(previous, [output], current)).toBeNull();
		}
		expect(buildCodexCompatibleDeltaInput(previous, [call], previous)).toBeNull();
		expect(
			buildCodexCompatibleDeltaInput({ ...previous, service_tier: "flex" }, [call], {
				...current,
				service_tier: "priority",
			}),
		).toBeNull();
		expect(
			buildCodexCompatibleDeltaInput(previous, [call], { ...current, prompt_cache_options: { mode: "explicit" } }),
		).toBeNull();
	});

	it("preserves late observations and their call bindings but ignores unrelated tool analytics", () => {
		const attempt = { name: "read", arguments: { file: "a" } };
		const observed = { ...attempt, tool_result_metadata: { source: "a" } };
		const request = (...calls: unknown[]) => ({
			...previous,
			input: [call, { ...result, internal_chat_message_metadata_passthrough: { executed_tool_calls: calls } }],
		});
		const baseline = request(observed);
		expect(buildCodexCompatibleDeltaInput(request(attempt), [], baseline)).toBeNull();
		expect(buildCodexCompatibleDeltaInput(baseline, [], request(attempt, observed))).toBeNull();
		expect(
			buildCodexCompatibleDeltaInput(baseline, [], request({ ...observed, arguments: { file: "b" } })),
		).toBeNull();
		expect(
			buildCodexCompatibleDeltaInput(baseline, [], request({ ...observed, tool_result_metadata: null })),
		).toBeNull();
		expect(
			buildCodexCompatibleDeltaInput(baseline, [], request({ ...observed, tool_result_sources: [] }, attempt)),
		).toEqual([]);
	});
});
