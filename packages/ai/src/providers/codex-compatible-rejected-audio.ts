import { asRecord } from "@oh-my-pi/pi-utils";
import type { Context } from "../types";
import { CodexMediaText } from "./codex-compatible-items";

export interface CodexRejectedAudio {
	itemIndex: number;
	partIndex: number;
	reason: "combined" | "recording" | "file";
}

type Rejection = CodexRejectedAudio["reason"] | "duration" | "unknownSize";
const failures = new WeakMap<Error, Rejection>();

function classify(code: unknown, message: string, status: unknown): Rejection | undefined {
	if (status === 404 && message === "Invalid input: Unknown `file_id` in input content.") return "file";
	if (status !== undefined && status !== 400) return;
	switch (code) {
		case "audio_too_short":
		case "invalid_audio":
		case "invalid_audio_data":
		case "invalid_audio_format":
		case "missing_audio_sample_rate":
			return "recording";
		case "audio_too_large": {
			if (message === "The combined audio input is too large.") return "combined";
			if (message === "The audio input is too long.") return "duration";
			if (message === "The audio input is too large.") return "recording";
			const duration = /^Audio duration ([\d.eE+-]+) exceeds maximum duration of ([\d.eE+-]+)\.$/.exec(message);
			if (duration && Number.isFinite(+duration[1]) && +duration[1] > +duration[2] && +duration[2] > 0)
				return "duration";
			const size = /^Audio must be less than ([\d.eE+-]+) MB in size\.$/.exec(message);
			if (size && Number.isFinite(+size[1]) && +size[1] > 0) return "recording";
			return "unknownSize";
		}
	}
}

export function markCodexAudioFailure<T extends Error>(error: T, event: Record<string, unknown>, status?: number): T {
	const detail = asRecord(event.error) ?? asRecord(asRecord(event.response)?.error) ?? event;
	const message = typeof detail.message === "string" ? detail.message.trim() : "";
	const kind = classify(detail.code, message, status ?? event.status ?? event.status_code ?? detail.status);
	if (kind) failures.set(error, kind);
	return error;
}

export function codexAudioFailure(error: unknown): Rejection | undefined {
	return error instanceof Error ? failures.get(error) : undefined;
}

export function codexAudioParts(item: Record<string, unknown>): unknown[] | undefined {
	if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
		return Array.isArray(item.output) ? item.output : undefined;
	}
	if ((item.type === "message" || item.type === undefined) && item.role === "user" && Array.isArray(item.content)) {
		return item.content;
	}
}

export function codexAudioPart(part: unknown): Record<string, unknown> | undefined {
	const p = asRecord(part);
	if (p?.type === "input_audio" || p?.type === "input_audio_file" || p?.type === "input_audio_url") return p;
}

export function hasCodexAudio(input: unknown): boolean {
	return (
		Array.isArray(input) &&
		input.some(value => {
			const item = asRecord(value);
			return item && codexAudioParts(item)?.some(codexAudioPart);
		})
	);
}

export function projectCodexRejectedAudio<T>(input: readonly T[], edits: readonly CodexRejectedAudio[]): T[] {
	const result: T[] = [];
	let retireReasoning = false;
	for (const [index, value] of input.entries()) {
		const item = asRecord(value);
		if (retireReasoning && item?.type === "reasoning") continue;
		const parts = item && codexAudioParts(item);
		if (!item || !parts || !edits.some(edit => edit.itemIndex === index)) {
			result.push(value);
			continue;
		}
		const metadata = asRecord(item.internal_chat_message_metadata_passthrough);
		const kinds = metadata?.content_item_kinds;
		const wrapper = (i: number) => {
			const part = parts[i];
			return (part instanceof CodexMediaText ? part.kind : Array.isArray(kinds) && kinds[i]) === "audio.wrapper";
		};
		const remove = new Set<number>();
		for (const edit of edits) {
			const i = edit.partIndex;
			if (edit.itemIndex !== index || !codexAudioPart(parts[i])) continue;
			if (edit.reason !== "file") retireReasoning = true;
			remove.add(i);
			if (wrapper(i - 1) && wrapper(i + 1)) {
				remove.add(i - 1);
				remove.add(i + 1);
			}
		}
		if (!remove.size) {
			result.push(value);
			continue;
		}
		const keep = (_: unknown, i: number) => !remove.has(i);
		const remaining = parts.filter(keep);
		const projected = { ...item };
		if (item.content === parts) {
			if (!remaining.length) continue;
			projected.content = remaining;
			delete projected.encrypted_content;
		} else {
			if (!remaining.length) {
				const combined = edits.some(edit => edit.itemIndex === index && edit.reason === "combined");
				remaining.push({
					type: "input_text",
					text: combined ? "[Audio omitted to fit the combined audio limit.]" : "[Rejected audio omitted.]",
				});
			}
			projected.output = remaining;
		}
		if (metadata) {
			const next = { ...metadata };
			for (const key of ["content_item_kinds", "content_item_metadata"]) {
				const list = metadata[key];
				if (Array.isArray(list)) {
					if (list.length !== parts.length || remove.size === parts.length) delete next[key];
					else next[key] = list.filter(keep);
				}
			}
			projected.internal_chat_message_metadata_passthrough = next;
		}
		result.push(projected as T);
	}
	return result;
}

interface Clip {
	itemIndex: number;
	partIndex: number;
	part: Record<string, unknown>;
	tool: boolean;
	turn: unknown;
}

function overlong(part: Record<string, unknown>, context?: Context): boolean {
	const url = part.audio_url;
	if (typeof url !== "string") return false;
	if (context) {
		for (const message of context.messages) {
			if (message.role !== "user" && message.role !== "toolResult") continue;
			if (!Array.isArray(message.content)) continue;
			for (const block of message.content) {
				if (block.type !== "audio" || !block.durationSeconds || !Number.isFinite(block.durationSeconds)) continue;
				const prefix = `data:${block.mimeType};base64,`;
				if (
					url.length === prefix.length + block.data.length &&
					url.startsWith(prefix) &&
					url.endsWith(block.data)
				) {
					return block.durationSeconds > 20 * 60;
				}
			}
		}
	}
	const format = asRecord(part.format);
	if (format?.type !== "audio/pcm" || typeof format.sample_rate !== "number" || format.sample_rate <= 0) return false;
	if (!url.startsWith("data:audio/pcm;base64,")) return false;
	const bytes = (url.length - url.indexOf(",") - 1) * 0.75 - (url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0);
	return bytes > 20 * 60 * format.sample_rate * 2;
}

function locate(input: readonly unknown[], kind: Rejection, context?: Context): CodexRejectedAudio | undefined {
	const clips: Clip[] = [];
	let lastUser = -1;
	let sampled = -1;
	let currentTurn: unknown;
	let opaque = false;
	let competingFile = false;
	for (const [itemIndex, value] of input.entries()) {
		const item = asRecord(value);
		if (!item) continue;
		if (item.type === "compaction" || item.type === "context_compaction" || asRecord(item.output)?.audio)
			opaque = true;
		if (item.file_id) competingFile = true;
		if (item.role === "assistant" || item.type === "function_call" || item.type === "custom_tool_call")
			sampled = itemIndex;
		const turn = asRecord(item.internal_chat_message_metadata_passthrough)?.turn_id;
		if (item.role === "user") {
			lastUser = itemIndex;
			currentTurn = turn;
		}
		const parts = codexAudioParts(item);
		if (!parts) continue;
		for (const [partIndex, value] of parts.entries()) {
			const part = codexAudioPart(value);
			if (!part) {
				if (asRecord(value)?.file_id) competingFile = true;
				continue;
			}
			const tool = parts === item.output;
			if (tool && part.file_id) competingFile = true;
			clips.push({ itemIndex, partIndex, part, tool, turn });
		}
	}
	if (kind === "combined") {
		if (clips.length < 2) return;
		const oldest = clips.find(clip => {
			if (clip.tool)
				return (
					clip.itemIndex < sampled ||
					(clip.turn && currentTurn && clip.turn !== currentTurn && clip.itemIndex < lastUser)
				);
			return (
				clip.itemIndex < lastUser &&
				(currentTurn && clip.turn ? clip.turn !== currentTurn : clip.itemIndex < sampled)
			);
		});
		if (oldest) return { itemIndex: oldest.itemIndex, partIndex: oldest.partIndex, reason: "combined" };
		return;
	}
	if (opaque || kind === "unknownSize") return;
	const files = clips.filter(clip => !clip.tool && typeof clip.part.file_id === "string" && clip.part.file_id);
	if (files.length === 1 && (kind === "file" ? !competingFile : clips.length === 1)) {
		return { itemIndex: files[0].itemIndex, partIndex: files[0].partIndex, reason: "file" };
	}
	if (kind === "file") return;
	const candidates =
		kind === "duration" && clips.length > 1 ? clips.filter(clip => overlong(clip.part, context)) : clips;
	if (candidates.length !== 1) return;
	const { itemIndex, partIndex, part } = candidates[0];
	if (itemIndex <= sampled || part.file_id || part.type === "input_audio_file") return;
	if (typeof part.audio_url !== "string" && typeof asRecord(part.input_audio)?.data !== "string") return;
	return { itemIndex, partIndex, reason: "recording" };
}

export class CodexAudioRecovery {
	#combined = 0;
	#file = false;

	reject(input: readonly unknown[], kind: Rejection, context?: Context): CodexRejectedAudio | undefined {
		if (kind === "combined" && this.#combined >= 3) return;
		const edit = locate(input, kind, context);
		if (edit?.reason === "combined") this.#combined++;
		if (edit?.reason === "file") {
			if (this.#file) return;
			this.#file = true;
		}
		return edit;
	}
}
