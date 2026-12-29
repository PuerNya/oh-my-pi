import type { Context, Message, Model, TextContent } from "@oh-my-pi/pi-ai";
import {
	type CodexRejectedAudio,
	projectCodexRejectedAudio,
} from "@oh-my-pi/pi-ai/providers/codex-compatible-rejected-audio";
import { decodeDataUri } from "@oh-my-pi/pi-ai/providers/openai-data-uri";
import { modelSupportsVideoRead } from "@oh-my-pi/pi-ai/providers/openai-shared";
import { getOpenAIResponsesHistoryItems } from "@oh-my-pi/pi-ai/utils";
import { isUnresolvedBlobRef } from "@oh-my-pi/pi-ai/utils/blob-ref";
import { resolveDecodedAudioBudget } from "@oh-my-pi/pi-catalog/compat/request-size";
import { isRecord } from "@oh-my-pi/pi-utils";
import { MAX_AUDIO_DURATION_SEC, readMp4DurationSeconds, readWavLayout } from "../utils/audio";
import { DEFAULT_EVICTION_STEP_PERCENT, steppedExcess } from "./provider-image-budget";

/** Sample rate the Responses wire assumes for headerless `audio/pcm` without one (`convertResponsesInputAudio`). */
const DEFAULT_PCM_SAMPLE_RATE = 16_000;
/** 3 KiB of decoded header bytes — past leading `LIST`/`bext` chunks in WAV or `ftyp`+`moov/mvhd` in faststart M4A. */
const HEADER_BASE64_CHARS = 4096;
const CODEX_AUDIO_BUDGET = 64 * 1024 * 1024;
const CODEX_SAMPLE_RATE = 24_000;
const CODEX_EMPTY_OUTPUT = "[Audio omitted to fit the combined audio limit.]";

type AudioOmissionReason = "limit" | "oversize";

type RecordingSite =
	| { kind: "block"; blockIndex: number }
	| { kind: "soundtrack" }
	| { kind: "replay"; itemIndex: number; partIndex: number; key: "content" | "output" }
	| { kind: "replaySoundtrack"; itemIndex: number };

interface Recording {
	messageIndex: number;
	site: RecordingSite;
	bytes: number;
	/** Charged from an upper-bound estimate, not a probed/header length: never judged `oversize`. */
	estimated: boolean;
	durationSeconds?: number;
	sourcePath?: string;
}

interface VideoReadCall {
	source: string;
	seconds?: number;
}

function formatAudioOmission(
	reason: AudioOmissionReason,
	durationSeconds: number | undefined,
	sourcePath: string | undefined,
): string {
	const why = reason === "oversize" ? "recording exceeds the provider audio limit" : "provider audio limit";
	let text = `[audio omitted: ${why}`;
	if (durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0) {
		text += `; ${durationSeconds >= 1 ? `${Math.round(durationSeconds)}s` : "<1s"}`;
	}
	if (sourcePath) text += `; source: ${sourcePath}`;
	return `${text}]`;
}

function payloadSeconds(
	base64: string,
	mimeType: string,
	pcmSampleRate: number | undefined,
	exactBytes: boolean,
): { seconds: number; estimated: boolean } {
	const padding = exactBytes && base64.endsWith("=") ? (base64.endsWith("==") ? 2 : 1) : 0;
	const bytes = Math.floor((base64.length * 3) / 4) - padding;
	if (mimeType.split(";")[0]!.trim().toLowerCase() === "audio/pcm") {
		return { seconds: bytes / (2 * (pcmSampleRate ?? DEFAULT_PCM_SAMPLE_RATE)), estimated: false };
	}
	const header = Buffer.from(base64.slice(0, HEADER_BASE64_CHARS), "base64");
	const wav = readWavLayout(header);
	if (wav && wav.byteRate > 0) {
		const available = wav.dataOffset < 0 ? bytes : bytes - wav.dataOffset;
		const dataBytes = wav.dataSize > 0 ? Math.min(wav.dataSize, available) : available;
		return { seconds: Math.max(0, dataBytes) / wav.byteRate, estimated: false };
	}
	const mp4Seconds = readMp4DurationSeconds(header);
	if (mp4Seconds !== undefined) return { seconds: mp4Seconds, estimated: false };
	return { seconds: MAX_AUDIO_DURATION_SEC, estimated: true };
}

function recordVideoReadCall(
	map: Map<string, VideoReadCall>,
	id: unknown,
	video: unknown,
	start: unknown,
	end: unknown,
): void {
	if (typeof id !== "string") return;
	const vid = typeof video === "string" ? video : "?";
	const startSec = typeof start === "number" && Number.isFinite(start) ? start : 0;
	const hasEnd = typeof end === "number" && Number.isFinite(end) && end > startSec;
	map.set(id, {
		source: hasEnd ? `video ${vid} ${startSec}s–${end}s` : `video ${vid}`,
		seconds: hasEnd ? end - startSec : undefined,
	});
}

function collectRecordings(
	context: Context,
	model: Model,
	bytesPerSecond: number,
): { recordings: Recording[]; total: number } {
	const recordings: Recording[] = [];
	const compatible = model.api === "codex-compatible-responses";
	let total = 0;
	const add = (
		messageIndex: number,
		site: RecordingSite,
		length: { seconds: number; estimated: boolean },
		durationSeconds: number | undefined,
		sourcePath?: string,
	) => {
		const bytes = compatible
			? 2 * Math.ceil((length.seconds > 0 ? length.seconds : MAX_AUDIO_DURATION_SEC) * (bytesPerSecond / 2))
			: Math.ceil(length.seconds * bytesPerSecond);
		total += bytes;
		recordings.push({ messageIndex, site, bytes, estimated: length.estimated, durationSeconds, sourcePath });
	};
	const sendsSoundtracks = modelSupportsVideoRead(model);
	const videoReads = new Map<string, VideoReadCall>();
	const addSoundtrack = (messageIndex: number, site: RecordingSite, audioUrl: unknown, callId: unknown) => {
		const audio = sendsSoundtracks && typeof audioUrl === "string" ? decodeDataUri(audioUrl) : undefined;
		if (!audio) return;
		const call = typeof callId === "string" ? videoReads.get(callId) : undefined;
		const raw = payloadSeconds(audio.data, audio.mimeType, undefined, compatible);
		const length = raw.estimated && call?.seconds !== undefined ? { seconds: call.seconds, estimated: true } : raw;
		const durationSeconds = length.estimated || length.seconds === call?.seconds ? undefined : length.seconds;
		add(messageIndex, site, length, durationSeconds, call?.source);
	};

	for (let messageIndex = 0; messageIndex < context.messages.length; messageIndex++) {
		const message = context.messages[messageIndex]!;
		if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type !== "toolCall" || block.providerMetadata?.type !== "video_read") continue;
				const { videoId, fileId, startSeconds, endSeconds } = block.providerMetadata;
				recordVideoReadCall(videoReads, block.id, videoId ?? fileId, startSeconds, endSeconds);
			}
			continue;
		}
		const replayItems =
			message.role === "user" || message.role === "developer"
				? getOpenAIResponsesHistoryItems(message.providerPayload, model.provider)
				: undefined;
		if (replayItems) {
			for (let itemIndex = 0; itemIndex < replayItems.length; itemIndex++) {
				const item = replayItems[itemIndex]!;
				if (item.type === "video_read_call") {
					recordVideoReadCall(
						videoReads,
						item.call_id,
						item.video_id ?? item.file_id,
						item.start_seconds,
						item.end_seconds,
					);
				} else if (item.type === "video_read_call_output" && isRecord(item.output)) {
					addSoundtrack(
						messageIndex,
						{ kind: "replaySoundtrack", itemIndex },
						isRecord(item.output.audio) ? item.output.audio.audio_url : undefined,
						item.call_id,
					);
				} else {
					const key =
						model.api === "codex-compatible-responses" &&
						(item.type === "function_call_output" || item.type === "custom_tool_call_output")
							? "output"
							: "content";
					const parts = item[key];
					if (!Array.isArray(parts)) continue;
					for (let partIndex = 0; partIndex < parts.length; partIndex++) {
						const part: unknown = parts[partIndex];
						if (!isRecord(part)) continue;
						if (
							part.type !== "input_audio" &&
							!(compatible && (part.type === "input_audio_file" || part.type === "input_audio_url"))
						)
							continue;
						const audio = typeof part.audio_url === "string" ? decodeDataUri(part.audio_url) : undefined;
						if (!audio && !compatible) continue;
						const rate =
							isRecord(part.format) && typeof part.format.sample_rate === "number"
								? part.format.sample_rate
								: undefined;
						const length = audio
							? payloadSeconds(audio.data, audio.mimeType, rate, compatible)
							: { seconds: MAX_AUDIO_DURATION_SEC, estimated: true };
						add(
							messageIndex,
							{ kind: "replay", itemIndex, partIndex, key },
							length,
							length.estimated ? undefined : length.seconds,
						);
					}
				}
			}
			continue;
		}
		if (Array.isArray(message.content)) {
			for (let blockIndex = 0; blockIndex < message.content.length; blockIndex++) {
				const block = message.content[blockIndex]!;
				if (block.type !== "audio" || isUnresolvedBlobRef(block.data)) continue;
				const probed = block.durationSeconds;
				const length =
					probed !== undefined && Number.isFinite(probed) && probed > 0
						? { seconds: probed, estimated: false }
						: payloadSeconds(block.data, block.mimeType, block.format?.sampleRate, compatible);
				add(
					messageIndex,
					{ kind: "block", blockIndex },
					length,
					length.estimated ? undefined : length.seconds,
					block.sourcePath,
				);
			}
		}
		if (message.role === "toolResult" && message.providerMetadata?.type === "video_read") {
			const output = message.providerMetadata.output;
			addSoundtrack(
				messageIndex,
				{ kind: "soundtrack" },
				typeof output === "object" ? output.audio?.audio_url : undefined,
				message.toolCallId,
			);
		}
	}
	return { recordings, total };
}

function chooseEvictions(
	recordings: readonly Recording[],
	budget: number,
	evictionStepPercent: number,
): Array<AudioOmissionReason | undefined> {
	const reasons: Array<AudioOmissionReason | undefined> = [];
	let kept = 0;
	let newestIndex = -1;
	for (let i = 0; i < recordings.length; i++) {
		const recording = recordings[i]!;
		if (!recording.estimated && recording.bytes > budget) {
			reasons[i] = "oversize";
		} else {
			kept += recording.bytes;
			newestIndex = i;
		}
	}
	if (kept <= budget) return reasons;
	const target = Math.max(0, kept - steppedExcess(kept - budget, budget, evictionStepPercent));
	// One eviction step in bytes (smallest non-zero excess rounds up to one step).
	const step = steppedExcess(1, budget, evictionStepPercent);
	for (let i = 0; i < recordings.length; i++) {
		if (i === newestIndex || reasons[i] !== undefined) continue;
		const recording = recordings[i]!;
		if (kept <= budget && (kept <= target || recording.bytes > step)) break;
		reasons[i] = "limit";
		kept -= recording.bytes;
	}
	return reasons;
}

function rewriteMessage(message: Message, notes: ReadonlyArray<[RecordingSite, string]>): Message {
	if (message.role === "assistant") return message;
	const firstKind = notes[0]?.[0].kind;
	if (
		(firstKind === "replay" || firstKind === "replaySoundtrack") &&
		message.role !== "toolResult" &&
		message.providerPayload?.type === "openaiResponsesHistory"
	) {
		const replayNotes = new Map<number, Array<[RecordingSite, string]>>();
		for (const entry of notes) {
			const site = entry[0];
			if (site.kind !== "replay" && site.kind !== "replaySoundtrack") continue;
			const list = replayNotes.get(site.itemIndex);
			if (list) list.push(entry);
			else replayNotes.set(site.itemIndex, [entry]);
		}
		const items: Array<Record<string, unknown>> = [];
		let pendingNotes: Array<{ type: "input_text"; text: string }> = [];
		const flushPendingNotes = () => {
			if (pendingNotes.length === 0) return;
			items.push({ type: "message", role: "user", content: pendingNotes });
			pendingNotes = [];
		};
		for (let itemIndex = 0; itemIndex < message.providerPayload.items.length; itemIndex++) {
			const item = message.providerPayload.items[itemIndex]!;
			const isCallOutput = typeof item.type === "string" && item.type.endsWith("_call_output");
			if (!isCallOutput) flushPendingNotes();
			const itemNotes = replayNotes.get(itemIndex);
			if (!itemNotes) {
				items.push(item);
				continue;
			}
			const first = itemNotes[0]![0];
			const key = first.kind === "replay" ? first.key : "content";
			const parts = item[key];
			const content = Array.isArray(parts) ? [...parts] : undefined;
			for (const [site, text] of itemNotes) {
				if (site.kind === "replay" && content) {
					content[site.partIndex] = { type: "input_text", text };
				} else if (site.kind === "replaySoundtrack") {
					const frames = isRecord(item.output) && Array.isArray(item.output.frames) ? item.output.frames : [];
					if (frames.length === 0) {
						items.push({ ...item, output: text });
					} else {
						items.push({ ...item, output: { frames } });
						pendingNotes.push({ type: "input_text", text });
					}
				}
			}
			if (content) items.push({ ...item, [key]: content });
		}
		flushPendingNotes();
		return { ...message, providerPayload: { ...message.providerPayload, items } };
	}

	const blockNotes = new Map<number, string>();
	let soundtrackNote: string | undefined;
	for (const [site, text] of notes) {
		if (site.kind === "block") blockNotes.set(site.blockIndex, text);
		else if (site.kind === "soundtrack") soundtrackNote = text;
	}
	const noted = (index: number): TextContent | undefined => {
		const text = blockNotes.get(index);
		return text === undefined ? undefined : { type: "text", text };
	};
	if (message.role === "toolResult") {
		const content = message.content.map((block, index) => noted(index) ?? block);
		if (soundtrackNote === undefined || message.providerMetadata?.type !== "video_read") {
			return { ...message, content };
		}
		const output = message.providerMetadata.output;
		const kept =
			typeof output === "object" && output.frames?.length
				? { output: { frames: output.frames }, note: soundtrackNote }
				: { output: soundtrackNote };
		return { ...message, content, providerMetadata: { ...message.providerMetadata, ...kept } };
	}
	if (typeof message.content === "string") return message;
	return { ...message, content: message.content.map((block, index) => noted(index) ?? block) };
}

function codexAudioBoundaries(messages: readonly Message[]): { start: number; sampled: number } {
	let start = 0;
	let sampled = -1;
	let turnId: string | undefined;
	let firstTaggedInput: number | undefined;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.codexTurnId && turnId && message.codexTurnId !== turnId) {
			start = i + 1;
			break;
		}
		turnId ??= message.codexTurnId;
		if (message.role === "assistant") {
			if ((message.stopReason === "error" || message.stopReason === "aborted") && !message.codexPartialOutput)
				continue;
			if (sampled < 0) sampled = i;
			if (message.stopReason === "stop" || message.stopReason === "length") {
				start = i + 1;
				break;
			}
		} else if (message.role === "user") {
			if (message.historyRewriteAt !== undefined || message.providerPayload?.type === "openaiResponsesHistory") {
				start = i + 1;
				break;
			}
			if (message.steering || message.synthetic || message.parentIrc || message.codexMail) continue;
			if (message.codexTurnId) firstTaggedInput = i;
			else {
				start = i;
				break;
			}
		}
	}
	return { start: firstTaggedInput ?? start, sampled };
}

function trimCodexReplayItem(
	item: Record<string, unknown>,
	sites: RecordingSite[],
): Record<string, unknown> | undefined {
	const first = sites[0]!;
	if (first.kind === "replaySoundtrack" && isRecord(item.output)) {
		const frames = item.output.frames;
		return { ...item, output: Array.isArray(frames) && frames.length ? { frames } : CODEX_EMPTY_OUTPUT };
	}
	const edits: CodexRejectedAudio[] = [];
	for (const site of sites) {
		if (site.kind === "replay") edits.push({ itemIndex: 0, partIndex: site.partIndex, reason: "combined" });
	}
	return projectCodexRejectedAudio([item], edits)[0];
}

function trimCodexAudio(context: Context, recordings: readonly Recording[]): Context {
	const { start, sampled } = codexAudioBoundaries(context.messages);
	let remaining = CODEX_AUDIO_BUDGET;
	const edits = new Map<number, RecordingSite[]>();
	for (const reserve of [true, false]) {
		for (let i = recordings.length - 1; i >= 0; i--) {
			const { messageIndex, site, bytes } = recordings[i]!;
			const required =
				messageIndex >= start &&
				(site.kind === "block" || site.kind === "soundtrack") &&
				(context.messages[messageIndex]!.role !== "toolResult" || messageIndex > sampled);
			if (required !== reserve) continue;
			if (reserve || remaining === CODEX_AUDIO_BUDGET || bytes <= remaining) {
				remaining = Math.max(0, remaining - bytes);
				continue;
			}
			const list = edits.get(messageIndex);
			if (list) list.push(site);
			else edits.set(messageIndex, [site]);
		}
	}
	if (!edits.size) return context;
	const messages: Message[] = [];
	let changed = false;
	for (let index = 0; index < context.messages.length; index++) {
		const message = context.messages[index]!;
		const sites = edits.get(index);
		if (!sites && !changed) {
			messages.push(message);
			continue;
		}
		let projected = message;
		const replay = sites?.[0] && "itemIndex" in sites[0];
		if (
			message.role !== "toolResult" &&
			message.providerPayload?.type === "openaiResponsesHistory" &&
			(replay || (changed && message.providerPayload.items.some(item => item.type === "reasoning")))
		) {
			const items: Record<string, unknown>[] = [];
			let cursor = sites?.length ?? 0;
			for (const [itemIndex, item] of message.providerPayload.items.entries()) {
				if (changed && item.type === "reasoning") continue;
				const end = cursor;
				while (sites && cursor > 0) {
					const site = sites[cursor - 1]!;
					if (!("itemIndex" in site) || site.itemIndex !== itemIndex) break;
					cursor--;
				}
				if (!sites || end === cursor) items.push(item);
				else {
					changed = true;
					const trimmed = trimCodexReplayItem(item, sites.slice(cursor, end));
					if (trimmed) items.push(trimmed);
				}
			}
			if (!items.length && replay) continue;
			projected = { ...message, providerPayload: { ...message.providerPayload, items } };
		}
		if (projected.role === "assistant") {
			const content = projected.content.filter(
				block => block.type !== "thinking" && block.type !== "redactedThinking",
			);
			if (content.length !== projected.content.length) projected = { ...projected, content };
		} else if (sites && !replay && Array.isArray(projected.content)) {
			changed = true;
			const removed = new Set<number>();
			for (const site of sites) if (site.kind === "block") removed.add(site.blockIndex);
			const content = projected.content.filter((_, i) => !removed.has(i));
			if (projected.role === "toolResult") {
				if (!content.length) content.push({ type: "text", text: CODEX_EMPTY_OUTPUT });
				projected = { ...projected, content };
				if (projected.providerMetadata?.type === "video_read" && sites.some(site => site.kind === "soundtrack")) {
					const { output } = projected.providerMetadata;
					const frames = typeof output === "object" ? output.frames : undefined;
					projected = {
						...projected,
						providerMetadata: {
							...projected.providerMetadata,
							output: frames?.length ? { frames } : CODEX_EMPTY_OUTPUT,
						},
					};
				}
			} else {
				if (!content.length) continue;
				projected = { ...projected, content };
				if (projected.role === "user" && projected.codexFilePrefixLength) {
					const start = projected.codexHarnessPrefix ? 1 : 0;
					const end = start + projected.codexFilePrefixLength;
					for (const index of removed) if (index >= start && index < end) projected.codexFilePrefixLength--;
				}
			}
		}
		messages.push(projected);
	}
	return { ...context, messages };
}

/** Clamp decoded audio on the request copy. Codex reserves current uploads and unsampled results before history. */
export function clampProviderContextAudio(
	context: Context,
	model: Model,
	evictionStepPercent = DEFAULT_EVICTION_STEP_PERCENT,
): Context {
	if (!model.input.includes("audio")) return context;
	if (model.api === "codex-compatible-responses") {
		const { recordings, total } = collectRecordings(context, model, CODEX_SAMPLE_RATE * 2);
		return total <= CODEX_AUDIO_BUDGET ? context : trimCodexAudio(context, recordings);
	}
	const budget = resolveDecodedAudioBudget(model);
	if (!budget) return context;
	const { recordings, total } = collectRecordings(context, model, budget.bytesPerSecond);
	if (total <= budget.byteBudget) return context;

	const reasons = chooseEvictions(recordings, budget.byteBudget, evictionStepPercent);
	const notesByMessage = new Map<number, Array<[RecordingSite, string]>>();
	for (let i = 0; i < recordings.length; i++) {
		const reason = reasons[i];
		if (!reason) continue;
		const recording = recordings[i]!;
		const note = formatAudioOmission(reason, recording.durationSeconds, recording.sourcePath);
		const list = notesByMessage.get(recording.messageIndex);
		if (list) list.push([recording.site, note]);
		else notesByMessage.set(recording.messageIndex, [[recording.site, note]]);
	}
	if (notesByMessage.size === 0) return context;

	const messages = context.messages.map((message, index) => {
		const notes = notesByMessage.get(index);
		return notes ? rewriteMessage(message, notes) : message;
	});
	return { ...context, messages };
}
