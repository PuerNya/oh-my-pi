import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { buildCompactionV2Request, requestCompactionV2Streaming } from "@oh-my-pi/pi-agent-core/compaction/openai";
import type { FetchImpl } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import * as utils from "@oh-my-pi/pi-utils";

beforeEach(() => {
	vi.spyOn(utils, "getInstallId").mockReturnValue("00000000-0000-4000-8000-000000000001");
});
afterEach(() => {
	vi.restoreAllMocks();
});

const model = buildModel({
	id: "gpt-6.3-astra",
	name: "Astra",
	provider: "gateway",
	api: "codex-compatible-responses",
	baseUrl: "https://gateway.example/v1",
	reasoning: true,
	preferWebsockets: false,
	input: ["text", "image", "audio"],
	inputConfig: ["text", "image", "audio"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 16384,
	remoteCompaction: { enabled: true, v2StreamingEnabled: true },
});
const combined = { code: "audio_too_large", message: "The combined audio input is too large." };
const unknownFile = "Invalid input: Unknown `file_id` in input content.";
const old = { type: "input_audio", audio_url: "data:audio/wav;base64,AAAA" };
const fresh = { type: "input_audio", audio_url: "data:audio/wav;base64,BBBB" };
const file = { type: "input_audio", file_id: "file-expired" };
const user = (...content: unknown[]) => ({ type: "message", role: "user", content });
const sse = (...events: unknown[]) =>
	new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
const item = { type: "compaction", encrypted_content: "checkpoint" };
const output = { type: "response.output_item.done", item };
const terminal = { type: "response.completed", response: { id: "resp_compact" } };

describe("Codex-compatible V2 audio repair", () => {
	test("restores earlier audio when a later file expires and keeps triggers out of retained history", async () => {
		const input = [user(old, file), user(fresh)];
		const request = buildCompactionV2Request(model, { model: model.id, input }, { sessionId: "compact-audio" });
		const sent: unknown[][] = [];
		const fetch: FetchImpl = async (_url, init) => {
			const body = init?.body;
			const text =
				body instanceof Uint8Array ? new TextDecoder().decode(Bun.zstdDecompressSync(body)) : String(body);
			sent.push(JSON.parse(text).input);
			if (sent.length === 1) return sse({ type: "response.failed", response: { error: combined } });
			if (sent.length === 2) return Response.json({ error: { message: unknownFile } }, { status: 404 });
			return sse(output, terminal);
		};
		const result = await requestCompactionV2Streaming(model, "test", request, undefined, { fetch });
		expect(sent).toHaveLength(3);
		for (const body of sent) {
			expect(body.at(-1)).toEqual({ type: "compaction_trigger" });
			expect(body.filter(entry => utils.asRecord(entry)?.type === "compaction_trigger")).toHaveLength(1);
		}
		expect(JSON.stringify(sent[1])).not.toContain("base64,AAAA");
		expect(JSON.stringify(sent[2])).toContain("base64,AAAA");
		expect(JSON.stringify(sent[2])).not.toContain("file-expired");
		expect(result.replacementHistory).toMatchObject([user(old), user(fresh), item]);
		expect(input).toEqual([user(old, file), user(fresh)]);
	});

	test.each(["ambiguous", "partial", "protected", "cancelled"])("does not retry %s audio failures", async scenario => {
		const controller = new AbortController();
		const input = scenario === "protected" ? [user(old, fresh)] : [user(old), user(fresh)];
		if (scenario === "ambiguous") input.push(user(file, { type: "input_image", file_id: "image" }));
		const request = buildCompactionV2Request(model, { model: model.id, input });
		if (scenario === "ambiguous")
			expect(request.prefix.input).toContainEqual(user(file, { type: "input_image", file_id: "image" }));
		let attempts = 0;
		const fetch: FetchImpl = async () => {
			attempts++;
			if (scenario === "ambiguous") return new Response(unknownFile, { status: 404 });
			if (scenario === "cancelled") controller.abort();
			return sse(...(scenario === "partial" ? [output] : []), { type: "error", status: 400, error: combined });
		};
		await expect(
			requestCompactionV2Streaming(model, "test", request, controller.signal, { fetch }),
		).rejects.toThrow();
		expect(attempts).toBe(1);
	});
});
