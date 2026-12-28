import { describe, expect, it } from "bun:test";
import { codexHistoryMessage } from "@oh-my-pi/pi-ai/providers/codex-compatible-input";
import { appendResponsesToolResultMessages } from "@oh-my-pi/pi-ai/providers/openai-shared";
import type { ResponseInput, ResponseInputContent } from "@oh-my-pi/pi-ai/providers/openai-responses-wire";
import { stream } from "@oh-my-pi/pi-ai/stream";
import type { ImageContent, UserMessage } from "@oh-my-pi/pi-ai/types";
import { UNRESOLVED_BLOB_IMAGE_PLACEHOLDER } from "@oh-my-pi/pi-ai/utils/blob-ref";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { captureFetch, installCodexTestHooks, requireRecord } from "./helpers/tai5";

installCodexTestHooks();

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const inline: ImageContent = { type: "image", mimeType: "image/png", data: png };
const local: ImageContent = { ...inline, codexLocalImage: true };
const open = { type: "input_text", text: "<image>" };
const close = { type: "input_text", text: "</image>" };
const image = { type: "input_image" as const, image_url: `data:image/png;base64,${png}` };
const wrapperKinds = ["images.wrapper", "user.image", "images.wrapper"];

const recording = { type: "audio" as const, mimeType: "audio/wav", data: "AAAA" };
const audio = { type: "input_audio" as const, audio_url: "data:audio/wav;base64,AAAA" };
const localAudio = { ...recording, codexLocalAudio: true as const, sourcePath: "private.wav" };
const audioOpen = { type: "input_text", text: "<audio>" };
const audioClose = { type: "input_text", text: "</audio>" };
const omittedAudio = {
	type: "input_text" as const,
	text: "audio content omitted because you do not support audio input",
};
const omittedImage = {
	type: "input_text" as const,
	text: "image content omitted because you do not support image input",
};

function mediaModel(provider: string, textOnly: boolean) {
	const model = buildModel({
		api: "codex-compatible-responses",
		id: "gpt-6.3-astra",
		name: "Astra",
		provider,
		baseUrl: "http://127.0.0.1:2455/backend-api",
		reasoning: true,
		input: ["text", "image", "audio"],
		inputConfig: textOnly ? ["text"] : ["text", "image", "audio"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
		preferWebsockets: false,
	});
	return model;
}

async function send(provider: string, responsesLite: boolean, message: UserMessage, textOnly = false) {
	const model = mediaModel(provider, textOnly);
	const fetch = captureFetch();
	await stream(model, { messages: [message] }, { apiKey: "test", fetch, responsesLite, reasoning: "low" }).result();
	const input = fetch.requests[0].body.input;
	if (!Array.isArray(input)) throw new Error("Missing Responses input");
	return requireRecord(input.at(-1), "user input");
}

describe("Codex compatible image inputs", () => {
	for (const custom of [false, true]) {
		it.each([false, true])(
			`keeps ordered tool audio in its own output (custom=${custom}, text only=%s)`,
			textOnly => {
				const items: ResponseInput = [];
				const hoisted: ResponseInputContent[] = [];
				const ids = new Set(["call_1"]);
				appendResponsesToolResultMessages(
					items,
					{
						role: "toolResult",
						toolName: "read",
						toolCallId: "call_1",
						timestamp: 1,
						isError: false,
						content: [localAudio, { type: "text", text: "middle" }, inline, recording],
					},
					mediaModel("openai", textOnly),
					false,
					false,
					ids,
					custom ? ids : undefined,
					true,
					undefined,
					undefined,
					hoisted,
				);
				const sound = textOnly ? omittedAudio : audio;
				expect(items).toEqual([
					{
						type: custom ? "custom_tool_call_output" : "function_call_output",
						call_id: "call_1",
						output: [
							sound,
							{ type: "input_text", text: "middle" },
							textOnly ? omittedImage : { ...image, detail: "auto" },
							sound,
						],
					},
				]);
				expect(hoisted).toEqual([]);
			},
		);
	}

	it("distinguishes CLI files from the skill after them even when wrappers and a reminder shift their positions", async () => {
		const item = await send("openai", true, {
			role: "user",
			timestamp: 1,
			codexSource: "skills",
			codexHarnessPrefix: true,
			codexFilePrefixLength: 4,
			content: [
				{ type: "text", text: "reminder" },
				localAudio,
				{ type: "text", text: " " },
				{ type: "text", text: "failed", codexMediaError: "image" },
				{ type: "text", text: "notes" },
				{ type: "text", text: "skill" },
			],
		});
		const metadata = requireRecord(item.internal_chat_message_metadata_passthrough, "metadata");
		const roles = (metadata.content_item_metadata as { provenance: { type: string } }[]).map(
			part => part.provenance.type,
		);
		expect(roles).toEqual(["harness", "harness", "user", "harness", "harness", "user", "skills"]);
	});

	it("does not confer harness provenance on native tag-shaped text without an origin", async () => {
		const tag = { type: "input_text", text: '<audio name=[Audio #1] path="private.wav">' };
		const saved = { type: "message", role: "user", content: [tag, audio, audioClose] };
		const item = await send(
			"openai",
			true,
			{
				role: "user",
				content: [recording],
				timestamp: 1,
				providerPayload: { type: "openaiResponsesHistory", provider: "openai", items: [saved] },
			},
			true,
		);
		expect(item.content).toEqual([audioOpen, omittedAudio, audioClose]);
		expect(item.internal_chat_message_metadata_passthrough).toMatchObject({
			content_item_kinds: ["user.text", "audio.unsupported", "user.text"],
			content_item_metadata: [
				{ provenance: { type: "user" } },
				{ provenance: { type: "harness", hook: false } },
				{ provenance: { type: "user" } },
			],
		});
	});

	it("replaces unsupported parts individually without classifying literal tags as labels", async () => {
		const item = await send(
			"openai",
			true,
			{
				role: "user",
				timestamp: 1,
				content: [inline, inline, localAudio, { type: "text", text: "</audio>" }, recording, local],
			},
			true,
		);
		expect(item.content).toEqual([
			omittedImage,
			omittedImage,
			audioOpen,
			omittedAudio,
			audioClose,
			audioClose,
			omittedAudio,
			open,
			omittedImage,
			close,
		]);
		const harness = { provenance: { type: "harness", hook: false } };
		expect(item.internal_chat_message_metadata_passthrough).toMatchObject({
			content_item_kinds: [
				"images.unsupported",
				"images.unsupported",
				"audio.wrapper",
				"audio.unsupported",
				"audio.wrapper",
				"user.text",
				"audio.unsupported",
				"images.wrapper",
				"images.unsupported",
				"images.wrapper",
			],
			content_item_metadata: [
				harness,
				harness,
				harness,
				harness,
				harness,
				{ provenance: { type: "user" } },
				harness,
				harness,
				harness,
				harness,
			],
		});
	});
	it("keeps a missing blob from shifting attribution onto an adjacent inline image during compaction", () => {
		const missing = { ...local, data: `blob:sha256:${"0".repeat(64)}` };
		const placeholder = { type: "input_text", text: UNRESOLVED_BLOB_IMAGE_PLACEHOLDER };
		const parts: Record<string, unknown>[] = [placeholder, image, image];
		const result = codexHistoryMessage(
			{ threadId: "thread", internal: true },
			{ role: "user", timestamp: 1, content: [missing, inline, local] },
			parts,
		);
		expect(result).toMatchObject({
			content: [placeholder, image, open, image, close],
			internal_chat_message_metadata_passthrough: {
				content_item_kinds: ["user.text", "user.image", ...wrapperKinds],
			},
		});
		expect(parts).toEqual([placeholder, image, image]);
	});

	it("does not classify or wrap agent-attributed user content", () => {
		const result = codexHistoryMessage(
			{ threadId: "thread", internal: true },
			{ role: "user", timestamp: 1, attribution: "agent", content: [local] },
			[image],
		);
		expect(result.content).toEqual([image]);
		expect(result).not.toHaveProperty("internal_chat_message_metadata_passthrough");
	});
	for (const provider of ["openai", "workbench"]) {
		it.each([true, false])(`distinguishes local, inline, and failed audio on ${provider} (Lite=%s)`, async lite => {
			const item = await send(provider, lite, {
				role: "user",
				timestamp: 1,
				content: [
					recording,
					{ ...localAudio, data: "" },
					localAudio,
					{ ...local, data: "" },
					{ type: "text", text: "</audio>" },
				],
			});
			expect(item.content).toEqual([
				audio,
				{ type: "input_text", text: "Codex cannot attach local audio." },
				audioOpen,
				audio,
				audioClose,
				{ type: "input_text", text: "Codex cannot attach local image." },
				audioClose,
			]);
			if (provider !== "openai") {
				expect(item).not.toHaveProperty("internal_chat_message_metadata_passthrough");
				return;
			}
			const user = { provenance: { type: "user" } };
			const harness = { provenance: { type: "harness", hook: false } };
			const metadata = requireRecord(item.internal_chat_message_metadata_passthrough, "metadata");
			expect(metadata.content_item_kinds).toEqual([
				"user.audio",
				"user.audio_preparation_error",
				"audio.wrapper",
				"user.audio",
				"audio.wrapper",
				"user.image_preparation_error",
				"user.text",
			]);
			expect(metadata.content_item_metadata).toEqual(
				lite ? [user, harness, harness, user, harness, harness, user] : undefined,
			);
		});

		it(`removes native local audio paths before replay to ${provider}`, async () => {
			const saved = {
				type: "message",
				role: "user",
				content: [{ ...audioOpen, text: '<audio name=[Audio #1] path="private.wav">' }, audio, audioClose, image],
				internal_chat_message_metadata_passthrough: {
					content_item_kinds: ["audio.wrapper", "user.audio", "audio.wrapper", "user.image"],
				},
			};
			const before = structuredClone(saved);
			const item = await send(
				provider,
				true,
				{
					role: "user",
					content: [localAudio],
					timestamp: 1,
					providerPayload: { type: "openaiResponsesHistory", provider, items: [saved] },
				},
				true,
			);
			expect(item.content).toEqual([audioOpen, omittedAudio, audioClose, omittedImage]);
			if (provider === "openai")
				expect(item.internal_chat_message_metadata_passthrough).toMatchObject({
					content_item_kinds: ["audio.wrapper", "audio.unsupported", "audio.wrapper", "images.unsupported"],
					content_item_metadata: Array(4).fill({ provenance: { type: "harness", hook: false } }),
				});
			else expect(item).not.toHaveProperty("internal_chat_message_metadata_passthrough");
			expect(saved).toEqual(before);
		});
		it.each([true, false])(`preserves mixed and consecutive images on ${provider} (Lite=%s)`, async lite => {
			const message: UserMessage = {
				role: "user",
				timestamp: 1,
				content: [
					{ type: "text", text: "<image>" },
					inline,
					{ type: "text", text: "</image>" },
					local,
					local,
					{ type: "text", text: "compare" },
				],
			};
			const item = await send(provider, lite, message);
			const part = lite ? image : { ...image, detail: "auto" };
			expect(item.content).toEqual([
				open,
				part,
				close,
				open,
				part,
				close,
				open,
				part,
				close,
				{ type: "input_text", text: "compare" },
			]);
			if (provider === "openai") {
				const user = { provenance: { type: "user" } };
				const label = { provenance: { type: "harness", hook: false } };
				expect(item.internal_chat_message_metadata_passthrough).toEqual({
					turn_id: expect.any(String),
					create_time: message.timestamp / 1000,
					...(lite && { content_item_metadata: [user, user, user, label, user, label, label, user, label, user] }),
					content_item_kinds: [
						"user.text",
						"user.image",
						"user.text",
						...wrapperKinds,
						...wrapperKinds,
						"user.text",
					],
				});
			} else expect(item).not.toHaveProperty("internal_chat_message_metadata_passthrough");
		});

		it(`replays native labels once without disclosing their local source on ${provider}`, async () => {
			const metadata = { content_item_kinds: [...wrapperKinds, ...wrapperKinds] };
			const saved = {
				type: "message",
				role: "user",
				id: "msg_saved",
				content: [
					open,
					image,
					close,
					{ ...open, text: '<image name=[Image #2] path="private.png">' },
					image,
					close,
				],
				internal_chat_message_metadata_passthrough: metadata,
			};
			const before = structuredClone(saved);
			const item = await send(provider, true, {
				role: "user",
				timestamp: 1,
				content: [local, local],
				providerPayload: { type: "openaiResponsesHistory", provider, items: [saved] },
			});
			expect(item.content).toEqual([open, image, close, open, image, close]);
			expect(item.internal_chat_message_metadata_passthrough).toEqual(provider === "openai" ? metadata : undefined);
			expect(saved).toEqual(before);
		});
	}
});
