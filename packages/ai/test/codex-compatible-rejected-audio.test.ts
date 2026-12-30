import { describe, expect, it } from "bun:test";
import {
	CodexAudioRecovery,
	projectCodexRejectedAudio,
} from "@oh-my-pi/pi-ai/providers/codex-compatible-rejected-audio";
import {
	bindCodexCompatibleHistory,
	type CodexAudioRejections,
} from "@oh-my-pi/pi-ai/providers/codex-compatible-state";
import { stream } from "@oh-my-pi/pi-ai/stream";
import type { Context, ProviderSessionState, UserMessage } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import {
	captureFetch,
	codexResponseEvents,
	createCompletedCodexSse,
	installCodexTestHooks,
	installScriptedWebSocket,
	replyWithAnswer,
	sseResponse,
	toSse,
	wsSession,
} from "./helpers/tai5";

installCodexTestHooks();

const audioModel = (provider: string) =>
	buildModel({
		api: "codex-compatible-responses",
		id: "gpt-6.3-astra",
		name: "Astra",
		provider,
		baseUrl: "http://127.0.0.1:2455/backend-api",
		reasoning: true,
		input: ["text", "audio"],
		preferWebsockets: true,
		inputConfig: ["text", "audio"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
	});
const model = audioModel("openai");
const combined = { code: "audio_too_large", message: "The combined audio input is too large." };

function recording(timestamp: number, data: string): UserMessage {
	return {
		role: "user",
		timestamp,
		content: [
			{ type: "text", text: `clip ${timestamp}` },
			{ type: "audio", mimeType: "audio/wav", data, codexLocalAudio: true },
		],
	};
}

function bindAudioHistory(options: { providerSessionState: Map<string, ProviderSessionState>; sessionId: string }) {
	const batches: CodexAudioRejections[] = [];
	bindCodexCompatibleHistory(
		options.providerSessionState,
		() => options.sessionId,
		() => ({ windowNumber: 0, contextWindowId: "audio-test" }),
		undefined,
		{
			read: () => undefined,
			readRejectedAudio: () => batches,
			commit: async (_thread, update) => {
				if (update && "rejectedAudio" in update) batches.push(update);
			},
		},
	);
}

describe("Codex-compatible audio validation", () => {
	it("keeps consecutive gateway recordings until a reply establishes history", async () => {
		const gateway = audioModel("workbench");
		const fetch = captureFetch((_, i) =>
			i === 0 || i === 2
				? Response.json({ error: combined }, { status: 400 })
				: sseResponse(createCompletedCodexSse("heard")),
		);
		using options = wsSession("gateway-audio", {
			apiKey: "test",
			fetch,
			preferWebsockets: false,
			maxHttpAttempts: 1,
		});
		bindAudioHistory(options);
		const context: Context = { messages: [recording(1, "AAAA"), recording(2, "BBBB")] };
		expect((await stream(gateway, context, options).result()).stopReason).toBe("error");
		expect(fetch.requests).toHaveLength(1);
		const original = JSON.stringify(fetch.requests[0].body.input);
		expect(original).not.toContain('"turn_id"');
		expect(original).toContain("base64,AAAA");
		expect(original).toContain("base64,BBBB");
		const first = await stream(gateway, context, options).result();
		context.messages.push(first, recording(3, "CCCC"));
		expect((await stream(gateway, context, options).result()).stopReason).toBe("stop");
		await stream(gateway, context, options).result();
		for (const index of [3, 4]) {
			const input = JSON.stringify(fetch.requests[index].body.input);
			expect(input).not.toContain("base64,AAAA");
			expect(input).toContain("base64,BBBB");
			expect(input).toContain("base64,CCCC");
		}
	});
	it("keeps current-turn recordings, fresh tool audio, and literal wrapper text", () => {
		const clip = { type: "input_audio_url", audio_url: "data:audio/wav;base64,AAAA" };
		const text = { type: "input_text", text: "<audio>" };
		const current = {
			role: "user",
			content: [clip],
			internal_chat_message_metadata_passthrough: { turn_id: "current" },
		};
		const input = [
			{
				role: "user",
				content: [text, text, clip, { type: "input_text", text: "</audio>" }],
				internal_chat_message_metadata_passthrough: {
					turn_id: "old",
					content_item_kinds: ["user.text", "audio.wrapper", "user.audio", "audio.wrapper"],
					content_item_metadata: [1, 2, 3, 4],
				},
			},
			{ type: "reasoning", encrypted_content: "stale" },
			current,
			current,
			{ type: "custom_tool_call_output", output: [clip] },
		];
		const recovery = new CodexAudioRecovery();
		const edit = recovery.reject(input, "combined");
		if (!edit) throw new Error("expected historical audio repair");
		const projected = projectCodexRejectedAudio(input, [edit]);
		expect(projected).toEqual([
			{
				role: "user",
				content: [text],
				internal_chat_message_metadata_passthrough: {
					turn_id: "old",
					content_item_kinds: ["user.text"],
					content_item_metadata: [1],
				},
			},
			current,
			current,
			input[4],
		]);
		expect(recovery.reject(projected, "combined")).toBeUndefined();
	});

	it.each([
		{ code: "invalid_audio_format", message: "Cannot decode audio." },
		{ code: "audio_too_large", message: "Audio duration 1300 exceeds maximum duration of 1200." },
	])("keeps $code terminal and omits only the rejected clip on subsequent turns", async error => {
		const fetch = captureFetch((_request, index) =>
			index === 0 ? Response.json({ error }, { status: 400 }) : sseResponse(createCompletedCodexSse("ok")),
		);
		using options = wsSession(`audio-${error.code}`, { fetch, preferWebsockets: false });
		bindAudioHistory(options);
		const context: Context = { messages: [recording(1, "AAAA")] };
		const failed = await stream(model, context, options).result();
		expect(failed.stopReason).toBe("error");
		expect(fetch.requests).toHaveLength(1);
		context.messages.push(recording(2, "BBBB"));
		const next = await stream(model, context, options).result();
		expect(next.stopReason).toBe("stop");
		const input = JSON.stringify(fetch.requests[1].body.input);
		expect(input).toContain("clip 1");
		expect(input).not.toContain("base64,AAAA");
		expect(input).toContain("base64,BBBB");
		expect(JSON.stringify(context.messages[0])).toContain("AAAA");
	});
	it("rebuilds the whole WS request after a rejected append without dropping the new recording", async () => {
		const ws = installScriptedWebSocket((socket, frame, index) => {
			if (index === 1) socket.sendJson({ type: "response.failed", response: { error: combined } });
			else replyWithAnswer(socket, frame, index);
		});
		using options = wsSession("audio-append", { preferWebsockets: true, maxHttpAttempts: 1 });
		const context: Context = { messages: [recording(1, "AAAA")] };
		const first = await stream(model, context, options).result();
		context.messages.push(first, recording(2, "BBBB"));
		const reply = await stream(model, context, options).result();
		expect(reply.stopReason).toBe("stop");
		expect(ws.requests[1].previous_response_id).toBe("resp_1");
		expect(ws.requests[2]).not.toHaveProperty("previous_response_id");
		const repaired = JSON.stringify(ws.requests[2].input);
		expect(repaired).toContain("clip 1");
		expect(repaired).not.toContain("base64,AAAA");
		expect(repaired).toContain("base64,BBBB");
	});

	it("limits aggregate repairs to three independently of HTTP retries", async () => {
		const fetch = captureFetch((_request, index) =>
			index === 0
				? sseResponse(createCompletedCodexSse("heard"))
				: Response.json({ error: combined }, { status: 400 }),
		);
		using options = wsSession("audio-budget", { fetch, preferWebsockets: false, maxHttpAttempts: 1 });
		const first = recording(1, "AAAA");
		if (!Array.isArray(first.content)) throw new Error("expected content parts");
		for (const data of ["BBBB", "CCCC", "DDDD"]) first.content.push({ type: "audio", mimeType: "audio/wav", data });
		const context: Context = { messages: [first] };
		const answer = await stream(model, context, options).result();
		context.messages.push(answer, recording(2, "EEEE"));
		const result = await stream(model, context, options).result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain(combined.message);
		expect(
			fetch.requests.slice(1).map(({ body }) => JSON.stringify(body.input).match(/data:audio\/wav/g)?.length),
		).toEqual([5, 4, 3, 2]);
		expect(JSON.stringify(fetch.requests.at(-1)?.body.input)).toContain("base64,EEEE");
	});

	it.each(["ordinary", "partial", "unknownSize", "rewritten"])("does not replay %s errors", async scenario => {
		const events = scenario === "partial" ? codexResponseEvents({ text: "already emitted" }).slice(0, -1) : [];
		const error =
			scenario === "ordinary"
				? { code: "invalid_request_error", message: combined.message }
				: scenario === "unknownSize"
					? { ...combined, message: `${combined.message} Check the request.` }
					: combined;
		events.push({ type: "response.failed", response: { error } });
		const fetch = captureFetch((_request, index) =>
			sseResponse(index ? toSse(events) : createCompletedCodexSse("heard")),
		);
		using options = wsSession(`audio-${scenario}`, { fetch, preferWebsockets: false });
		const context: Context = { messages: [recording(1, "AAAA")] };
		const first = await stream(model, context, options).result();
		context.messages.push(first, recording(2, "BBBB"));
		const result = await stream(model, context, {
			...options,
			onPayload: payload => {
				if (scenario !== "rewritten") return;
				const { input } = payload as { input: unknown[] };
				input.reverse();
			},
		}).result();
		expect(result.stopReason).toBe("error");
		expect(fetch.requests).toHaveLength(2);
		if (scenario === "partial") expect(result.content).toMatchObject([{ type: "text", text: "already emitted" }]);
	});
});
