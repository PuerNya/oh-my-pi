import { resolveCatalogPolicy } from "@oh-my-pi/pi-catalog/compat/catalog-policy";
import type { CatalogPolicyInputs } from "@oh-my-pi/pi-catalog/types";
import { asRecord } from "@oh-my-pi/pi-utils";
import type { DeveloperMessage, Message, Model, ToolResultMessage, UserMessage } from "../types";
import { getOpenAIResponsesHistoryPayload, stripOpenAIResponsesInternalMetadataForReplay } from "../utils";
import { codexAgentMessage, type CodexEffortHistory } from "./codex-compatible-history";
import {
	codexContentSource,
	codexCreationTime,
	CodexItemMetadata,
	CodexMediaText,
	codexMediaError,
	unsupportedCodexMedia,
	type CodexItemTurns,
	codexReplayMetadata,
} from "./codex-compatible-items";
import { type InputItem, resolveCodexResponsesLite } from "./openai-codex/request-transformer";

/** Base instructions, extra developer blocks and Lite's tool declarations occupy input slots. */
export function countCodexPinnedItems(
	model: Model,
	system: readonly string[] | string | undefined,
	tools: number,
): number {
	let count = tools > 0 && resolveCodexResponsesLite(undefined, model) ? 1 : 0;
	if (typeof system === "string") return system.trim() ? count + 1 : count;
	if (system) for (const text of system) if (text.trim()) count++;
	return count;
}

/** Count history before WebSocket delta selection. The final request also includes pinned Lite items. */
export function countCodexInputItems(
	model: Model,
	messages: readonly Message[],
	effort?: { history: CodexEffortHistory; plan(input: InputItem[]): void },
): number {
	let count = 0;
	const updates: InputItem[] | undefined = effort && [];
	let lastUpdate = -1;
	for (const message of messages) {
		if (effort && updates) {
			effort.history.replay(message, model, updates);
			if (updates.length) {
				if (lastUpdate !== count) lastUpdate = ++count;
				updates.length = 0;
			}
		}
		if (message.role === "toolResult") {
			count++;
			continue;
		}
		if (message.role === "user" && message.codexDialogue) {
			count += 2;
			continue;
		}
		const payload =
			message.role === "assistant" && (message.api !== model.api || message.model !== model.id)
				? undefined
				: getOpenAIResponsesHistoryPayload(
						"providerPayload" in message ? message.providerPayload : undefined,
						model.provider,
						message.role === "assistant" ? message.provider : undefined,
					);
		if (payload?.items.length) {
			if (message.role === "assistant" && !payload.dt) {
				count = 0;
				lastUpdate = -1;
			}
			for (const item of payload.items) {
				if (item.type !== "configuration_update") count++;
				else if (effort && lastUpdate !== count) lastUpdate = ++count;
			}
		} else if (message.role === "assistant") {
			for (const part of message.content) {
				if (
					part.type === "toolCall" ||
					(part.type === "text" && part.text.trim()) ||
					(part.type === "thinking" && part.thinkingSignature)
				)
					count++;
			}
		} else if (typeof message.content === "string" ? message.content.trim() : message.content.length) {
			count++;
		}
	}
	if (effort && updates) {
		effort.history.finish(updates);
		effort.plan(updates);
		if (updates.length && lastUpdate !== count) count++;
	}
	return count;
}

// Codex context_manager/normalize.rs keys prompt-only repairs by the source item, not the turn.
const SYNTHETIC_OUTPUT_ID_NAMESPACE = "90d38d3e-6a5b-4d52-bfe2-2f1e634bfac4";

export function syntheticCodexResultId(prefix: "fco" | "ctco" | "tso", sourceId: string): string {
	return `${prefix}_${Bun.randomUUIDv5(`${prefix}:${sourceId}`, SYNTHETIC_OUTPUT_ID_NAMESPACE)}`;
}

export function codexSdkCallId(id: string, known?: ReadonlySet<string>, prefix = ""): string {
	const separator = id.search(/[\n|]/);
	if (separator < 0 || known?.has(prefix + id)) return id;
	if (known) {
		for (let i = id.length - 1; i > separator; i--) {
			if (id[i] !== "|" && id[i] !== "\n") continue;
			const candidate = id.slice(0, i);
			if (known.has(prefix + candidate)) return candidate;
		}
	}
	return separator > 0 ? id.slice(0, separator) : id;
}

/** SDK ids combine call_id and the optional native item id. */
export function codexCallItemId(id: string): string | undefined {
	const separator = id.search(/[\n|]/);
	return separator > 0 ? id.slice(separator + 1) || undefined : undefined;
}

/** Disambiguate SDK results when custom and function calls share a call_id. */
export class CodexResultKinds {
	#through = 0;
	#functions = new Map<string, InputItem>();
	#custom = new Map<string, InputItem>();

	reset(): void {
		this.#through = 0;
		this.#functions.clear();
		this.#custom.clear();
	}

	isCustom(
		items: readonly InputItem[],
		message: ToolResultMessage,
		callId = codexSdkCallId(message.toolCallId),
	): boolean {
		for (; this.#through < items.length; this.#through++) {
			const item = items[this.#through]!;
			if (typeof item.call_id !== "string") continue;
			if (item.type === "custom_tool_call") this.#custom.set(item.call_id, item);
			if (item.type === "function_call" || item.type === "local_shell_call") this.#functions.set(item.call_id, item);
		}
		const id = message.toolCallId;
		const custom = this.#custom.get(callId);
		if (!custom) return false;
		const fn = this.#functions.get(callId);
		if (!fn) return true;
		const source = id.slice(callId.length + 1);
		if (source && source === fn.id) return false;
		if (source && source === custom.id) return true;
		if (message.codexResultId?.startsWith("fco_")) return false;
		if (message.codexResultId?.startsWith("ctco_")) return true;
		return message.toolName !== fn.name && (message.toolName === custom.name || !!source?.startsWith("ctc_"));
	}
}

/** Stamp only the outgoing result, leaving the stored message and the pairing key untouched. */
export function assignCodexResultId(item: InputItem, message: ToolResultMessage): void {
	if (item.id) return;
	const prefix =
		item.type === "function_call_output"
			? "fco"
			: item.type === "custom_tool_call_output"
				? "ctco"
				: item.type === "tool_search_output"
					? "tso"
					: undefined;
	if (!prefix) return;
	if (message.codexResultId) {
		item.id = message.codexResultId;
		return;
	}
	if (asRecord(message.details)?.__synthetic === true) {
		const sourceId = codexCallItemId(message.toolCallId);
		if (sourceId) item.id = syntheticCodexResultId(prefix, sourceId);
		return;
	}
	// Legacy logs and SDK messages have no persisted UUID. Never key them by the current branch or request.
	const timestamp = message.timestamp;
	const key = `${prefix}:${timestamp}:${item.call_id ?? message.toolCallId}`;
	if (Number.isInteger(timestamp) && timestamp >= 0 && timestamp <= 0xffffffffffff) {
		const time = timestamp.toString(16).padStart(12, "0");
		item.id = `${prefix}_${time.slice(0, 8)}-${time.slice(8)}-7${Bun.randomUUIDv5(key, "oid").slice(15)}`;
	} else {
		item.id = `${prefix}_${Bun.randomUUIDv5(key, "oid")}`;
	}
}

/** A compaction override can select this adapter independently of the chat API. */
export function codexRequestPolicy(model: CatalogPolicyInputs): Readonly<Record<string, unknown>> {
	return resolveCatalogPolicy(
		model.api === "codex-compatible-responses" ? model : { ...model, api: "codex-compatible-responses" },
	);
}

/** Codex selects the built-in provider by identity, independently of a base URL override. */
export function usesCodexOpenAIProvider(model: CatalogPolicyInputs): boolean {
	return codexRequestPolicy(model).codexOpenAIProvider === true;
}

/** Compact the private request array only. Adjacent updates describe a single change; the last wins. */
export function normalizeCodexUpdates(input: InputItem[], enabled: boolean): void {
	let write = 0;
	for (let read = 0; read < input.length; read++) {
		const item = input[read];
		if (item.type === "configuration_update") {
			if (!enabled || input[read + 1]?.type === "configuration_update") continue;
		}
		if (write !== read) input[write] = item;
		write++;
	}
	if (write !== input.length) input.length = write;
}

/** Thread-scoped prefixes and reconstruction state for legacy messages without a saved identity. */
export interface CodexInputContext {
	threadId: string;
	internal: boolean;
	responsesLite?: boolean;
	turns?: CodexItemTurns;
	historyStartedAt?: number;
	messageNamespace?: string;
	occurrences?: Map<string, number>;
}

export function codexPrefixId(kind: "msg" | "at", threadId: string, content: string): string {
	return `${kind}_${Bun.randomUUIDv5(content, Bun.randomUUIDv5(threadId, "oid"))}`;
}

/** Keep the original millisecond and derive UUIDv7's 74 random bits from the thread and history position. */
function historyMessageId(context: CodexInputContext, key: string, timestamp: number | undefined): string {
	if (timestamp === undefined || !Number.isInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffffffff) {
		return `msg_${Bun.randomUUIDv7()}`;
	}
	const time = timestamp.toString(16).padStart(12, "0");
	const namespace = (context.messageNamespace ??= Bun.randomUUIDv5(context.threadId, "oid"));
	// UUIDv5 already encodes the RFC variant; retain the suffix after its version nibble.
	const suffix = Bun.randomUUIDv5(key, namespace).slice(15);
	return `msg_${time.slice(0, 8)}-${time.slice(8)}-7${suffix}`;
}

// Literal user text can be identical to a wrapper. Keep the distinction off the wire.
function wrapLocalMedia<T>(source: UserMessage["content"], content: T[]): (T | CodexMediaText)[] {
	if (typeof source === "string") return content;
	let wrapped: (T | CodexMediaText)[] | undefined;
	let index = 0;
	let start = 0;
	for (const block of source) {
		if (block.type === "text" && !block.text.trim()) continue;
		const part = content[index++];
		const localImage =
			block.type === "image"
				? block.codexLocalImage
				: block.type === "text" && block.codexUnsupportedImage === "local";
		if (!localImage && !(block.type === "audio" && (block.codexLocalAudio || block.sourcePath))) continue;
		const media = localImage ? "image" : "audio";
		if (part instanceof CodexMediaText && part.kind.endsWith("_preparation_error")) continue;
		if (asRecord(part)?.type !== `input_${media}` && !(part instanceof CodexMediaText)) continue;
		wrapped ??= [];
		for (; start < index - 1; start++) wrapped.push(content[start]);
		const kind = localImage ? "images.wrapper" : "audio.wrapper";
		wrapped.push(new CodexMediaText(`<${media}>`, kind), part, new CodexMediaText(`</${media}>`, kind));
		start = index;
	}
	if (!wrapped) return content;
	for (; start < content.length; start++) wrapped.push(content[start]);
	return wrapped;
}

export function codexInputMessage<T>(
	context: CodexInputContext,
	role: "developer" | "user",
	content: T[],
	key: string,
	classify = true,
	timestamp = context.historyStartedAt,
	savedId?: string,
	origin?: UserMessage | DeveloperMessage,
) {
	const id =
		savedId && /^msg_[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(savedId)
			? savedId
			: historyMessageId(context, key, timestamp);
	const message = { type: "message" as const, id, role, content };
	if (!context.internal) return message;
	const source = origin?.codexSource ?? (origin?.synthetic ? "harness" : undefined);
	if (!classify && !source && !context.turns) return message;
	const metadata = new CodexItemMetadata();
	if (timestamp !== undefined) metadata.create_time = codexCreationTime(timestamp);
	if (origin?.codexTurnId) metadata.turn_id = origin.codexTurnId;
	else if (!origin && role === "user") metadata.turn_id = context.turns?.previous;
	else context.turns?.input(metadata, !origin);
	if (classify) {
		const kinds: string[] = [];
		for (const part of content) {
			const type = asRecord(part)?.type;
			if (part instanceof CodexMediaText) kinds.push(part.kind);
			else if (type === "input_text")
				kinds.push(role === "developer" ? "generic.developer_instructions" : "user.text");
			else if (role === "user" && type === "input_image") kinds.push("user.image");
			else if (
				role === "user" &&
				(type === "input_audio" || type === "input_audio_url" || type === "input_audio_file")
			)
				kinds.push("user.audio");
			else break;
		}
		if (kinds.length === content.length) metadata.content_item_kinds = kinds;
	}
	if (context.responsesLite) {
		if (source) {
			let fileBlocks = 0;
			if (origin?.role === "user" && origin.codexFilePrefixLength && Array.isArray(origin.content)) {
				const start = origin.codexHarnessPrefix ? 1 : 0;
				const end = Math.min(origin.content.length, start + origin.codexFilePrefixLength);
				for (let i = start; i < end; i++) {
					const block = origin.content[i];
					if (block.type !== "text" || block.text.trim()) fileBlocks++;
				}
			}
			metadata.content_item_metadata = content.map((part, index) => {
				if (part instanceof CodexMediaText && part.kind.endsWith(".wrapper")) return codexContentSource(part.kind);
				const file = fileBlocks > 0 && !(index === 0 && origin?.role === "user" && origin.codexHarnessPrefix);
				if (file) fileBlocks--;
				if (part instanceof CodexMediaText) return codexContentSource(part.kind);
				if (file) return { provenance: { type: "user" } };
				return {
					provenance:
						source === "hook" || source === "harness"
							? { type: "harness", hook: source === "hook" }
							: { type: source },
				};
			});
		} else if (!origin && role === "user") {
			metadata.content_item_metadata = content.map(() => ({ provenance: { type: "tool" } }));
		} else if (metadata.content_item_kinds) {
			metadata.content_item_metadata = metadata.content_item_kinds.map(codexContentSource);
		}
		if (origin?.role === "user" && origin.codexHarnessPrefix && metadata.content_item_metadata?.length) {
			metadata.content_item_metadata[0] = { provenance: { type: "harness", hook: false } };
		}
	}
	return { ...message, internal_chat_message_metadata_passthrough: metadata };
}

/** Native replay still occupies its original slot among messages sent in the same millisecond. */
export function reserveCodexHistoryPosition(
	context: CodexInputContext,
	message: UserMessage | DeveloperMessage,
): string {
	const stamp = `history:${message.role}:${message.timestamp}`;
	const occurrences = (context.occurrences ??= new Map());
	const sequence = occurrences.get(stamp) ?? 0;
	occurrences.set(stamp, sequence + 1);
	return `${stamp}:${sequence}`;
}

export function codexHistoryMessage<T>(
	context: CodexInputContext,
	message: UserMessage | DeveloperMessage,
	content: T[],
) {
	const agent = codexAgentMessage(message, content);
	if (agent) {
		reserveCodexHistoryPosition(context, message);
		if (!context.internal) return agent;
		const metadata = new CodexItemMetadata();
		metadata.create_time = codexCreationTime(message.timestamp);
		if (message.codexTurnId) metadata.turn_id = message.codexTurnId;
		else context.turns?.input(metadata);
		if (context.responsesLite)
			metadata.content_item_metadata = content.map(() => ({ provenance: { type: "tool", namespace: "functions" } }));
		return { ...agent, internal_chat_message_metadata_passthrough: metadata };
	}
	const classify =
		!message.synthetic && (message.role === "developer" || (message.attribution !== "agent" && !message.parentIrc));
	return codexInputMessage(
		context,
		message.role,
		classify && message.role === "user" ? wrapLocalMedia(message.content, content) : content,
		reserveCodexHistoryPosition(context, message),
		classify,
		message.timestamp,
		message.codexMessageId,
		message,
	);
}

export function stampCodexResult(context: CodexInputContext, item: InputItem, message: ToolResultMessage): void {
	assignCodexResultId(item, message);
	if (!context.internal || !item.id || asRecord(message.details)?.__synthetic === true) return;
	const metadata = new CodexItemMetadata();
	metadata.turn_id = message.codexTurnId ?? context.turns?.previous;
	metadata.create_time = codexCreationTime(message.timestamp);
	item.internal_chat_message_metadata_passthrough = metadata;
}

export function projectCodexItemId<T extends InputItem>(item: T): T {
	if (typeof item.id !== "string") return item;
	const separator = item.id.indexOf("_");
	if (separator > 0 && separator < item.id.length - 1) return item;
	const copy = { ...item };
	delete copy.id;
	return copy;
}

/** Strip OpenAI-only replay fields on the request copy, never on the stored history. */
export function projectCodexReplayItem<T extends InputItem>(
	item: T,
	internal: boolean,
	lite = false,
	modalities?: readonly string[],
): T {
	let projected = stripOpenAIResponsesInternalMetadataForReplay(projectCodexItemId(item), "preserve", internal);
	if (internal && item.internal_chat_message_metadata_passthrough !== undefined) {
		const metadata = codexReplayMetadata(item, lite);
		if (projected === item) projected = { ...item };
		if (metadata) projected.internal_chat_message_metadata_passthrough = metadata;
		else delete projected.internal_chat_message_metadata_passthrough;
	}
	const message = item.type === "message" || (!item.type && item.role !== undefined);
	const tool = item.type === "function_call_output" || item.type === "custom_tool_call_output";
	const parts = message ? item.content : tool ? item.output : undefined;
	if (Array.isArray(parts)) {
		const kinds = asRecord(item.internal_chat_message_metadata_passthrough)?.content_item_kinds;
		let content: unknown[] | undefined;
		let metadata: CodexItemMetadata | undefined;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			const kind = Array.isArray(kinds) ? kinds[i] : undefined;
			let replacement: CodexMediaText | undefined;
			if (part?.type === "input_text" && message && item.role === "user" && typeof part.text === "string") {
				if (kind === "user.audio_preparation_error") replacement = codexMediaError("audio");
				else if (kind === "user.image_preparation_error") replacement = codexMediaError("image");
				else if (part.text.startsWith("<") && part.text.endsWith(">")) {
					const match = /^<(image|audio) name=\[(?:Image|Audio) #\d+\] path=".*">$/s.exec(part.text);
					if (!match) continue;
					const media = match[1];
					const wrapper = media === "image" ? "images.wrapper" : "audio.wrapper";
					if (Array.isArray(kinds) ? kind !== wrapper : parts[i + 1]?.type !== `input_${media}`) continue;
					content ??= parts.slice();
					content[i] = { type: "input_text", text: `<${media}>` };
					continue;
				}
			} else if (modalities && part?.type === "input_image" && !modalities.includes("image")) {
				replacement = unsupportedCodexMedia("image");
			} else if (modalities && part?.type === "input_audio" && !modalities.includes("audio")) {
				replacement = unsupportedCodexMedia("audio");
			}
			if (!replacement) continue;
			content ??= parts.slice();
			content[i] = replacement;
			if (!internal || !message) continue;
			if (!metadata) {
				metadata = codexReplayMetadata(item, lite) ?? {};
				metadata.content_item_kinds = parts.map((p, j) => {
					if (Array.isArray(kinds) && typeof kinds[j] === "string") return kinds[j];
					if (p?.type === "input_image") return "user.image";
					if (p?.type === "input_audio") return "user.audio";
					return item.role === "developer" ? "generic.developer_instructions" : "user.text";
				});
				if (lite && metadata.content_item_metadata?.length !== parts.length) {
					metadata.content_item_metadata = metadata.content_item_kinds.map(codexContentSource);
				}
			}
			if (metadata.content_item_kinds) metadata.content_item_kinds[i] = replacement.kind;
			if (metadata.content_item_metadata) metadata.content_item_metadata[i] = codexContentSource(replacement.kind);
		}
		if (content) projected = message ? { ...projected, content } : { ...projected, output: content };
		if (metadata) projected.internal_chat_message_metadata_passthrough = metadata;
	} else if (item.type === "image_generation_call" && modalities && !modalities.includes("image")) {
		projected = { ...projected, result: "" };
	}
	if (internal) return projected;
	const dropEncrypted = item.type !== "reasoning" && item.type !== "compaction" && item.type !== "context_compaction";
	if (!("encrypted_function_args" in item) && !(dropEncrypted && "encrypted_content" in item)) return projected;
	const wire = projected === item ? { ...item } : projected;
	Reflect.deleteProperty(wire, "encrypted_function_args");
	if (dropEncrypted) Reflect.deleteProperty(wire, "encrypted_content");
	return wire;
}
