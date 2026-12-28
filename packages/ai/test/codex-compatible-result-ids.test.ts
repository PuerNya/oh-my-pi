import { expect, it } from "bun:test";
import { projectCodexReplayItem } from "@oh-my-pi/pi-ai/providers/codex-compatible-input";
import { buildCodexCompatibleDeltaInput } from "@oh-my-pi/pi-ai/providers/openai-shared";
import { buildTransformedCodexRequestBody } from "@oh-my-pi/pi-ai/providers/codex-compatible-responses";
import { type InputItem, transformRequestBody } from "@oh-my-pi/pi-ai/providers/openai-codex/request-transformer";
import type { AssistantMessage, Context, ToolResultMessage } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { createCodexModel } from "./helpers";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const model = buildModel({
	api: "codex-compatible-responses",
	id: "gpt-6.3-astra",
	name: "Astra",
	provider: "workbench",
	baseUrl: "http://127.0.0.1/v1",
	reasoning: true,
	input: ["text"],
	cost: zero,
	contextWindow: 128000,
	maxTokens: 16384,
});
const call: AssistantMessage = {
	role: "assistant",
	api: model.api,
	provider: model.provider,
	model: model.id,
	usage: { ...zero, totalTokens: 0, cost: { ...zero, total: 0 } },
	stopReason: "toolUse",
	timestamp: 1700000000000,
	content: [{ type: "toolCall", id: "call_1|fc_existing", name: "lookup", arguments: {} }],
};
const result: ToolResultMessage = {
	role: "toolResult",
	toolCallId: "call_1|fc_existing",
	toolName: "lookup",
	content: [{ type: "text", text: "No result provided" }],
	isError: true,
	timestamp: call.timestamp + 1,
};

async function request(messages: Context["messages"], sessionId: string, compact = false, responsesLite = false) {
	return buildTransformedCodexRequestBody(
		model,
		{ systemPrompt: [], messages },
		{
			sessionId,
			responsesLite,
			reasoning: "low",
			codexCompaction: compact
				? {
						operationId: "compact",
						trigger: "manual",
						phase: "standalone_turn",
						reason: "user_requested",
						strategy: "memento",
						implementation: "responses_compaction_v2",
					}
				: undefined,
		},
	);
}

async function output(messages: Context["messages"], sessionId: string, compact = false) {
	const body = await request(messages, sessionId, compact);
	return body.input?.find(item => item.type === "function_call_output");
}

it("replays stored result identity across a cold fork and V2 without replacing call_id", async () => {
	const saved = { ...result, codexResultId: "fco_018bcfe5-6801-7ffd-bfac-fb187f528bc1" };
	for (const compact of [false, true]) {
		const item = await output(structuredClone([call, saved]), compact ? "fork" : "parent", compact);
		expect(item).toMatchObject({ id: saved.codexResultId, call_id: "call_1" });
		expect(item).not.toHaveProperty("internal_chat_message_metadata_passthrough");
	}
});

it("reconstructs an SDK error result independently of identical synthetic text and branch identity", async () => {
	const first = await output([call, result], "parent");
	expect(first?.id).toMatch(/^fco_018bcfe5-6801-7/);
	expect((await output(structuredClone([call, result]), "fork", true))?.id).toBe(first?.id);
	expect(result).not.toHaveProperty("codexResultId");
});

it("keys pre-conversion prompt repairs by the source item even when the following turn changes", async () => {
	for (const timestamp of [call.timestamp + 10, call.timestamp + 100]) {
		const next = { role: "user" as const, content: "continue", timestamp };
		const item = await output([call, next], `resume-${timestamp}`);
		expect(item).toMatchObject({
			id: "fco_742749b0-3645-5d32-a172-676827826a07",
			call_id: "call_1",
			output: "aborted",
		});
	}
});

for (const lite of [false, true]) {
	it(`appends only the real result after an opaque WS call (lite=${lite})`, async () => {
		const raw = "run|native\npart_";
		const source = { type: "function_call", id: "opaque", call_id: raw, name: "lookup", arguments: "{}" };
		const native: AssistantMessage = {
			...call,
			content: [{ type: "toolCall", id: `${raw}|opaque`, name: "lookup", arguments: {} }],
			providerPayload: { type: "openaiResponsesHistory", dt: true, items: [source] },
		};
		const current = await request(
			[native, { ...result, toolCallId: raw, codexResultId: "fco_saved" }],
			"ws",
			false,
			lite,
		);
		const index = current.input?.findIndex(item => item.type === "function_call") ?? -1;
		expect(index).toBeGreaterThanOrEqual(0);
		const previous = { ...current, input: current.input?.slice(0, index) };
		const anchor = projectCodexReplayItem(source, false, lite);
		expect(anchor).not.toHaveProperty("id");
		expect(buildCodexCompatibleDeltaInput(previous, [anchor], current)).toMatchObject([
			{ type: "function_call_output", call_id: raw, id: "fco_saved" },
		]);
		expect(buildCodexCompatibleDeltaInput(previous, [{ ...anchor, call_id: "run" }], current)).toBeNull();
	});

	it(`pairs native ids literally before projecting source ids (lite=${lite})`, async () => {
		const raw = `same|part\n${"x".repeat(70)}:?!_`;
		const items = [
			{ type: "function_call", name: "lookup", arguments: "{}", id: "opaque", call_id: "same" },
			{ type: "function_call", name: "lookup", arguments: "{}", id: "fc_\n", call_id: raw },
			{ type: "custom_tool_call", name: "edit", input: "x", id: "ctc_", call_id: "same|part" },
			{ type: "tool_search_call", execution: "client", arguments: {}, id: "_id", call_id: "same\npart" },
			{ type: "local_shell_call", call_id: "same_" },
		];
		const original = structuredClone(items);
		const id = `${raw}|fc_\n`;
		const native: AssistantMessage = {
			...call,
			content: [{ type: "toolCall", id, name: "lookup", arguments: {} }],
			providerPayload: { type: "openaiResponsesHistory", dt: true, items },
		};
		const body = await request(
			[native, { ...result, toolCallId: id, codexResultId: "fco_real" }],
			"raw",
			false,
			lite,
		);
		const wire = body.input?.filter(item => item.call_id !== undefined) ?? [];
		expect(wire.map(item => [item.type, item.call_id, item.id])).toEqual([
			["function_call", "same", undefined],
			["function_call_output", "same", "fco_4f5f4a6a-ad90-5dc9-bcad-4d5fa45f5962"],
			["function_call", raw, "fc_\n"],
			["custom_tool_call", "same|part", undefined],
			["custom_tool_call_output", "same|part", "ctco_92343581-1c5f-57ac-aa6b-c02eacc0ed8c"],
			["tool_search_call", "same\npart", undefined],
			["tool_search_output", "same\npart", "tso_4fe2f15b-b451-528c-903a-7665c5da1805"],
			["local_shell_call", "same_", undefined],
			["function_call_output", "same_", undefined],
			["function_call_output", raw, "fco_real"],
		]);
		expect(wire[0]).not.toHaveProperty("id");
		expect(items).toEqual(original);
	});

	it(`repairs unexecuted SDK calls next to their source without inventing item ids (lite=${lite})`, async () => {
		const interrupted: AssistantMessage = {
			...call,
			stopReason: "aborted",
			content: [
				{ type: "toolCall", id: "same", name: "lookup", arguments: {} },
				{ type: "toolCall", id: "same|", name: "edit", customWireName: "edit", arguments: { input: "x" } },
			],
		};
		const placeholder = { ...result, toolCallId: "same", details: { __synthetic: true } };
		const body = await request([interrupted, placeholder, result], "sdk", false, lite);
		const items = body.input?.filter(item => item.call_id !== undefined);
		expect(items).toMatchObject([
			{ type: "function_call", call_id: "same" },
			{ type: "function_call_output", call_id: "same", output: "aborted" },
			{ type: "custom_tool_call", call_id: "same" },
			{ type: "custom_tool_call_output", call_id: "same", output: "aborted" },
		]);
		for (const item of items ?? []) expect(item).not.toHaveProperty("id");
		expect(JSON.stringify(body.input)).not.toContain("No result provided");
	});

	it(`keeps independent SDK results with the same call id (lite=${lite})`, async () => {
		const mixed: AssistantMessage = {
			...call,
			providerPayload: {
				type: "openaiResponsesHistory",
				dt: true,
				items: [{ type: "function_call", name: "lookup", arguments: "{}", call_id: "call_1", id: "fc_existing" }],
			},
			content: [
				...call.content,
				{
					type: "toolCall",
					id: "call_1|ctc_edit",
					name: "edit",
					customWireName: "edit",
					arguments: { input: "x" },
				},
			],
		};
		const custom = { ...result, toolCallId: "call_1|ctc_edit", toolName: "edit", codexResultId: "ctco_saved" };
		const body = await request([mixed, custom, { ...result, codexResultId: "fco_saved" }], "mixed", true, lite);
		expect(body.input?.filter(item => item.type?.endsWith("_output"))).toMatchObject([
			{ type: "custom_tool_call_output", id: "ctco_saved", call_id: "call_1" },
			{ type: "function_call_output", id: "fco_saved", call_id: "call_1" },
		]);
	});

	it(`pairs native replay by kind and preserves external and hosted results (lite=${lite})`, async () => {
		const items = [
			{ type: "function_call", name: "lookup", arguments: "{}", id: "opaque", call_id: "shared" },
			{ type: "custom_tool_call", name: "edit", input: "x", id: "", call_id: "shared" },
			{ type: "tool_search_call", execution: "client", call_id: "shared", arguments: {} },
			{ type: "custom_tool_call_output", id: "ctco_saved", call_id: "shared", output: "ok" },
			{ type: "local_shell_call", call_id: "shell" },
			{ type: "function_call_output", call_id: "shell", output: "shell output" },
			{ type: "function_call_output", name: "external", output: "named" },
			{ type: "tool_search_output", execution: "server", call_id: "hosted", tools: [] },
			{ type: "function_call_output", call_id: "absent", output: "lost" },
			{ type: "custom_tool_call_output", call_id: "shell", output: "lost" },
			{ type: "tool_search_output", call_id: "shell", execution: "client", tools: [] },
		];
		const original = structuredClone(items);
		const native: AssistantMessage = {
			...call,
			content: [{ type: "toolCall", id: "shared|opaque", name: "lookup", arguments: {} }],
			providerPayload: { type: "openaiResponsesHistory", dt: true, items },
		};
		const body = await request([native], "native", false, lite);
		const outputs = body.input?.filter(item => item.type?.endsWith("_output"));
		expect(outputs).toMatchObject([
			{
				type: "function_call_output",
				call_id: "shared",
				output: "aborted",
				id: "fco_4f5f4a6a-ad90-5dc9-bcad-4d5fa45f5962",
			},
			{ type: "tool_search_output", call_id: "shared", status: "completed", execution: "client", tools: [] },
			items[3],
			items[5],
			items[6],
			items[7],
		]);
		expect(outputs?.[1]).not.toHaveProperty("id");
		expect(JSON.stringify(body.input)).not.toContain("lost");
		expect(items).toEqual(original);
	});
}

it("repairs native tool items with Codex UUIDv5 identities only on the compatible request copy", async () => {
	const input: InputItem[] = [
		{ type: "function_call", id: "fc_existing", call_id: "call_a" },
		{ type: "custom_tool_call", id: "ctc_existing", call_id: "call_b" },
		{ type: "tool_search_call", id: "tsc_existing", call_id: "call_c", execution: "client" },
		{ type: "local_shell_call", id: "lsh_existing", call_id: "call_d" },
	];
	const body = await transformRequestBody(
		{ model: model.id, input },
		model,
		{},
		{
			developerMessages: [],
			compatible: { threadId: "resumed", internal: false },
		},
	);
	expect(body.input?.filter(item => item.type?.endsWith("_output"))).toMatchObject([
		{ call_id: "call_a", id: "fco_742749b0-3645-5d32-a172-676827826a07" },
		{ call_id: "call_b", id: "ctco_8f7250b9-0572-5ae2-b78e-be6f950756dd" },
		{ call_id: "call_c", id: "tso_cf1714c1-5e82-5082-94d1-b44a4421fb22", tools: [] },
		{ call_id: "call_d", id: "fco_6a53316f-40ea-524c-81e6-b960e914ff5b" },
	]);
	expect(input.some(item => item.type?.endsWith("_output"))).toBe(false);
	const old = await transformRequestBody({ model: model.id, input }, createCodexModel(model.id));
	expect(old.input?.filter(item => item.type?.endsWith("_output")).map(item => item.id)).toEqual([
		undefined,
		undefined,
	]);
});
