import { asRecord } from "@oh-my-pi/pi-utils";
import type { AssistantMessage } from "../types";
import type { InputItem } from "./openai-codex/request-transformer";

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

type Source =
	| { type: "user" | "unknown" | "skills" | "agents_md" }
	| { type: "developer_instructions"; from_additional_requirements: boolean }
	| { type: "harness"; hook: boolean }
	| { type: "tool"; namespace?: string };

/** Only fresh projections have this prototype; persisted input is checked again on replay. */
export class CodexItemMetadata {
	declare turn_id?: string;
	declare create_time?: number;
	declare content_item_kinds?: string[];
	declare content_item_metadata?: { provenance: Source }[];
}

/** A response owns its input batch, whereas a tool result belongs to the preceding call.
 * Only the unsampled tail takes the live request ID. A legacy response ends a batch even
 * when it lacks an ID: never relabel its inputs with a later turn. */
export class CodexItemTurns {
	readonly #pending: CodexItemMetadata[] = [];
	#started = false;
	#first?: string;
	previous?: string;

	input(metadata: CodexItemMetadata, prefix = false): void {
		if (prefix && this.#started) metadata.turn_id = this.#first;
		else this.#pending.push(metadata);
	}

	finish(turnId: string | undefined): void {
		if (!this.#started) {
			this.#first = turnId;
			this.#started = true;
		}
		if (turnId) for (const metadata of this.#pending) metadata.turn_id = turnId;
		this.#pending.length = 0;
		this.previous = turnId;
	}
}

export function codexCreationTime(timestamp: number): number | undefined {
	return Number.isFinite(timestamp) && timestamp >= 0 ? timestamp / 1000 : undefined;
}

export class CodexMediaText {
	readonly type = "input_text" as const;
	readonly #kind: string;
	constructor(
		readonly text: string,
		kind: string,
	) {
		this.#kind = kind;
	}
	get kind(): string {
		return this.#kind;
	}
}

export function unsupportedCodexMedia(media: "image" | "audio"): CodexMediaText {
	return new CodexMediaText(
		`${media} content omitted because you do not support ${media} input`,
		media === "image" ? "images.unsupported" : "audio.unsupported",
	);
}

export function codexMediaError(media: "image" | "audio"): CodexMediaText {
	return new CodexMediaText(`Codex cannot attach local ${media}.`, `user.${media}_preparation_error`);
}

export function codexContentSource(kind: string): { provenance: Source } {
	switch (kind) {
		case "model.base_instructions":
		case "images.wrapper":
		case "audio.wrapper":
		case "images.unsupported":
		case "audio.unsupported":
		case "user.image_preparation_error":
		case "user.audio_preparation_error":
			return { provenance: { type: "harness", hook: false } };
		case "generic.developer_instructions":
			return { provenance: { type: "developer_instructions", from_additional_requirements: false } };
		default:
			return { provenance: { type: "user" } };
	}
}

/** Add the producing turn to the request copy without replacing recorded server metadata. */
export function stampCodexAssistantItems(items: InputItem[], message: AssistantMessage): void {
	if (!message.codexTurnId) return;
	for (let index = 0; index < items.length; index++) {
		const item = items[index];
		if (
			item.type === "configuration_update" ||
			item.type === "compaction_trigger" ||
			item.role === "user" ||
			item.role === "developer"
		)
			continue;
		const metadata = asRecord(item.internal_chat_message_metadata_passthrough);
		if (typeof metadata?.turn_id === "string" && metadata.turn_id.length) continue;
		items[index] = {
			...item,
			internal_chat_message_metadata_passthrough: { ...metadata, turn_id: message.codexTurnId },
		};
	}
}

function sourceForReplay(entry: unknown): { provenance: Source } | undefined {
	const part = asRecord(entry);
	if (!part) return undefined;
	const source = asRecord(part.provenance);
	if (!source) {
		if (typeof part.source_tool_namespace === "string")
			return { provenance: { type: "tool", namespace: part.source_tool_namespace } };
		if (part.harness_injected === true) return { provenance: { type: "harness", hook: false } };
		return { provenance: { type: "unknown" } };
	}
	switch (source.type) {
		case "user_configured":
			return { provenance: { type: "unknown" } };
		case "user":
		case "unknown":
		case "skills":
		case "agents_md":
			return { provenance: { type: source.type } };
		case "developer_instructions":
			if (typeof source.from_additional_requirements !== "boolean") return undefined;
			return {
				provenance: { type: source.type, from_additional_requirements: source.from_additional_requirements },
			};
		case "harness":
			if (source.hook !== undefined && typeof source.hook !== "boolean") return undefined;
			return { provenance: { type: source.type, hook: source.hook === true } };
		case "tool":
			if (source.namespace != null && typeof source.namespace !== "string") return undefined;
			return { provenance: { type: source.type, namespace: source.namespace ?? undefined } };
		default:
			return undefined;
	}
}

/** Accept only protocol fields. Output token counts, cell IDs and tool inventories are producer-only. */
export function codexReplayMetadata(item: InputItem, lite: boolean): CodexItemMetadata | undefined {
	const metadata = asRecord(item.internal_chat_message_metadata_passthrough);
	if (!metadata || item.type === "configuration_update" || item.type === "compaction_trigger") return undefined;
	const result: CodexItemMetadata = {};
	if (typeof metadata.turn_id === "string" && metadata.turn_id.length) result.turn_id = metadata.turn_id;
	if (typeof metadata.create_time === "number" && Number.isFinite(metadata.create_time))
		result.create_time = metadata.create_time;
	const kinds = metadata.content_item_kinds;
	if (Array.isArray(kinds) && kinds.every(kind => typeof kind === "string")) result.content_item_kinds = kinds;
	const sources = metadata.content_item_metadata;
	if (lite && Array.isArray(sources)) {
		const parts = sources.map(sourceForReplay);
		if (parts.every(part => part !== undefined)) result.content_item_metadata = parts;
	}
	return Object.keys(result).length ? result : undefined;
}
