import { STANDARD_EFFORTS } from "@oh-my-pi/pi-catalog/effort";
import { asRecord, cloneJsonTree } from "@oh-my-pi/pi-utils";
import type {
	AssistantMessage,
	Context,
	DeveloperMessage,
	Message,
	Model,
	OpenAIResponsesHistoryPayload,
	UserMessage,
} from "../types";
import type { CodexMetadataSessionState } from "./codex-compatible-state";
import type { InputItem, ReasoningConfig } from "./openai-codex/request-transformer";
import type { ConfigurationUpdateItem } from "./openai-configuration-update";

type Effort = ReasoningConfig["effort"];
type EffortRecord = NonNullable<OpenAIResponsesHistoryPayload["codexEffort"]>;
const wireEfforts = new Set<string>([...STANDARD_EFFORTS, "none", "disabled"]);

export interface CodexEffortUpdate {
	anchor: string;
	threadId: string;
	turnId: string;
	provider: string;
	update: Effort;
	window?: number | string;
}

export interface CodexEffortJournal {
	read(provider: string, window: number | string | undefined): ReadonlyMap<string, CodexEffortUpdate> | undefined;
	commit(threadId: string, update?: CodexEffortUpdate): Promise<void>;
}

export function isCodexEffortUpdate(value: unknown): value is CodexEffortUpdate {
	const entry = asRecord(value);
	return (
		!!entry &&
		typeof entry.anchor === "string" &&
		typeof entry.threadId === "string" &&
		typeof entry.turnId === "string" &&
		typeof entry.provider === "string" &&
		typeof entry.update === "string" &&
		wireEfforts.has(entry.update) &&
		(entry.window === undefined || typeof entry.window === "string" || typeof entry.window === "number")
	);
}

/** Never infer accepted samples from provider replay items or failed replies. */
function acceptedHistory(message: AssistantMessage, model: Model): OpenAIResponsesHistoryPayload | undefined {
	if (
		message.api !== model.api ||
		message.provider !== model.provider ||
		message.stopReason === "aborted" ||
		message.stopReason === "error" ||
		message.providerPayload?.type !== "openaiResponsesHistory"
	) {
		return undefined;
	}
	return message.providerPayload;
}

/** Append after the accepted input, so truncating the turn also removes its override. */
function appendUpdate(input: (InputItem | ConfigurationUpdateItem)[], effort: Effort): void {
	input.push({ type: "configuration_update", reasoning: { effort } });
}

/** Rebuild controls at their owning input boundaries, not at indices in a different thread's wire prefix. */
export class CodexEffortHistory {
	#lastUpdate?: Effort;
	#replayed = false;
	selected?: Effort;
	record?: EffortRecord;

	#anchor?: string;
	#pending?: CodexEffortUpdate;
	readonly #updates?: ReadonlyMap<string, CodexEffortUpdate>;
	readonly journal?: CodexEffortJournal;

	constructor(
		readonly window?: number | string,
		journal?: CodexEffortJournal,
		provider?: string,
		readOnly = false,
	) {
		if (provider) this.#updates = journal?.read(provider, window);
		if (!readOnly) this.journal = journal;
	}

	/** A journal entry belongs after the input, even if the next message is another prompt rather than a reply. */
	replay(message: Message, model: Model, input: InputItem[]): void {
		if (message.role !== "assistant") {
			const anchor =
				message.role === "toolResult"
					? message.codexResultId
					: (message.role === "user" && message.codexMail?.native?.id) || message.codexMessageId;
			if (!anchor && message.role === "developer" && message.synthetic) return;
			this.finish(input);
			this.#anchor = anchor;
			this.#pending = anchor ? this.#updates?.get(anchor) : undefined;
			return;
		}
		if ((message.stopReason === "aborted" || message.stopReason === "error") && !message.codexPartialOutput) return;
		const pending = this.#pending;
		this.finish(input);
		this.#anchor = undefined;
		this.#pending = undefined;
		const payload = acceptedHistory(message, model);
		if (!payload) return;
		const saved = payload.codexEffort;
		if (saved?.window !== this.window) return;
		this.#replayed = true;
		if (!pending && saved?.update !== undefined && wireEfforts.has(saved.update)) {
			appendUpdate(input, saved.update);
			this.#lastUpdate = saved.update;
		}
	}

	finish(input: InputItem[]): void {
		if (!this.#pending) return;
		this.#replayed = true;
		this.#lastUpdate = this.#pending.update;
		appendUpdate(input, this.#pending.update);
	}

	resumeTurn(threadId: string): string | undefined {
		return this.#pending?.threadId === threadId ? this.#pending.turnId : undefined;
	}

	commit(threadId: string, turnId: string, provider: string): Promise<void> | undefined {
		if (!this.journal || !this.#anchor || !this.record) return;
		const { update, window } = this.record;
		if (this.#pending && update === this.#pending.update && threadId === this.#pending.threadId) return;
		return this.journal.commit(
			threadId,
			update ? { anchor: this.#anchor, threadId, turnId, provider, window, update } : undefined,
		);
	}

	plan(input: InputItem[], base: Effort, selected: Effort, pinned: boolean, threadId?: string): void {
		const record: EffortRecord = { base };
		if (this.window !== undefined) record.window = this.window;
		// History can restore updates, not the live request pin of a different process, branch or model.
		if (this.#pending && this.#pending.threadId === threadId && this.#pending.update === selected) {
			// A completed reply can later travel without its branch journal, e.g. in a compaction snapshot.
			record.update = selected;
		} else if ((!pinned && this.#replayed) || (this.#lastUpdate ?? base) !== selected) {
			appendUpdate(input, selected);
			record.update = selected;
		}
		this.record = record;
	}
}

/** Preserve already projected and redacted text; never recover a payload by parsing the user prompt. */
export function codexAgentMessage(message: UserMessage | DeveloperMessage, content: unknown[]) {
	const native = message.role === "user" && message.attribution === "agent" && message.codexMail?.native;
	if (
		!native ||
		!content.length ||
		!content.every((part): part is { type: "input_text"; text: string } => {
			const block = asRecord(part);
			return block?.type === "input_text" && typeof block.text === "string";
		})
	)
		return undefined;
	return {
		type: "agent_message" as const,
		id: native.id,
		author: native.author,
		recipient: native.recipient,
		content,
	};
}

const MAX_PENDING_MESSAGES = 1024;

function supportedId(id: string | undefined): string | undefined {
	return id && /^resp_(?:[0-9a-f]{32}|[0-9a-f]{48}|[0-9a-f]{50})$/.test(id) ? id : undefined;
}

interface MailProjection {
	predecessorIds?: string[];
	matchedMail?: string[];
}

/** Reconcile the accepted history with the items surviving normalization, hooks and WS delta selection. */
class PendingMail {
	readonly #items = new Map<string, { delivery: string; item: InputItem }>();

	constructor(
		readonly pending: Map<string, string | undefined>,
		readonly previous: string | undefined,
		readonly mutable: boolean,
		readonly replayed?: ReadonlySet<string>,
	) {}

	bind(delivery: string, item: InputItem): void {
		if (this.replayed?.has(delivery) && item.type !== "agent_message") return;
		if (item.id && this.pending.has(delivery)) {
			this.#items.set(item.id, { delivery, item });
		}
	}

	snapshot(): void {
		if (!this.mutable) return;
		for (const bound of this.#items.values()) bound.item = cloneJsonTree(bound.item);
	}

	project(input: readonly InputItem[] | undefined, carried?: readonly InputItem[]): MailProjection {
		const sources = new Set<string>();
		let unknown = this.previous === undefined;
		if (this.previous && this.previous !== "first" && this.previous !== "abandoned") sources.add(this.previous);
		const matched = new Set<string>();
		for (const items of [input, carried]) {
			if (!items) continue;
			for (let i = items.length - 1; i >= 0 && matched.size < this.#items.size; i--) {
				const item = items[i];
				const bound = item.id && this.#items.get(item.id);
				if (!bound || !Bun.deepEquals(item, bound.item) || matched.has(bound.delivery)) continue;
				matched.add(bound.delivery);
				const source = this.pending.get(bound.delivery);
				if (source) sources.add(source);
				else unknown = true;
			}
		}
		if (this.previous === "abandoned" && !matched.size) unknown = true;
		return {
			predecessorIds: unknown ? undefined : [...sources],
			matchedMail: matched.size ? [...matched] : undefined,
		};
	}
}

export interface CodexSamplingSource {
	startNewTurn: boolean;
	inputTurnId?: string;
	predecessorIds?: string[];
	mail?: PendingMail;
}

function restoredDeliveries(session: CodexMetadataSessionState | undefined, context: Context) {
	const origin = session?.origin;
	if (!session || !origin || origin.historyInitialization === "new" || origin.historyInitialization === "cleared") {
		return undefined;
	}
	if (session.restoredMail) return session.restoredMail;
	const nativeIds = new Set<string>();
	const consumedBy = new Set<string | number>();
	const consumed = new Set<string>();
	for (let i = context.messages.length - 1; i >= 0; i--) {
		const message = context.messages[i];
		if (message.role === "assistant") {
			const payload = message.providerPayload;
			if (payload?.type !== "openaiResponsesHistory" || !payload.codexConsumedMail?.length) continue;
			consumedBy.add(message.responseId ?? message.timestamp);
			for (const id of payload.codexConsumedMail) consumed.add(id);
		} else if (message.role === "user") {
			const mail = message.codexMail;
			if (!mail?.native) continue;
			if (mail.threadId === session.threadId && mail.responseId && !consumed.has(mail.id)) continue;
			nativeIds.add(mail.native.id);
		}
	}
	session.restoredMail = { recipient: origin.agentName ?? "/root", nativeIds, consumedBy };
	return session.restoredMail;
}

/** Delivery IDs identify input records, not senders. Retire only those named by an accepted sample. */
export function codexSamplingSource(
	model: Model,
	context: Context,
	threadId: string,
	internal: boolean,
	mutable: boolean,
	session?: CodexMetadataSessionState,
): CodexSamplingSource {
	const restored = internal ? restoredDeliveries(session, context) : undefined;
	let pending: Map<string, string | undefined> | undefined;
	let replayed: Set<string> | undefined;
	let previous: string | "first" | "abandoned" | undefined = "first";
	let inputTurnId: string | undefined;
	let interrupted: string | undefined;
	let continuation = false;
	for (const message of context.messages) {
		if (message.role === "toolResult") continue;
		if (
			message.role === "developer" &&
			message.synthetic &&
			message.codexSource === "harness" &&
			!message.codexMessageId
		)
			continue;
		if (message.role === "user" && message.codexMail) {
			const mail = message.codexMail;
			if (mail.native && restored?.nativeIds.has(mail.native.id)) {
				if (mail.native.recipient !== restored.recipient || message.attribution !== "agent") continue;
				(replayed ??= new Set()).add(mail.id);
			} else if (mail.threadId && mail.threadId !== threadId) continue;
			if (mail.startsTurn) {
				previous = "first";
				continuation = false;
			}
			if (internal && message.content.length > 0) {
				pending ??= new Map();
				const known =
					!replayed?.has(mail.id) &&
					pending.size < MAX_PENDING_MESSAGES &&
					mail.provider === model.provider &&
					mail.threadId === threadId;
				pending.set(mail.id, known ? supportedId(mail.responseId) : undefined);
			}
			continue;
		}
		if (message.role === "user" && message.parentIrc) {
			previous = undefined;
			continue;
		}
		if (message.role !== "assistant") {
			if (
				restored &&
				message.providerPayload?.type === "openaiResponsesHistory" &&
				(!message.providerPayload.provider || message.providerPayload.provider === model.provider)
			) {
				for (const item of message.providerPayload.items) {
					if (
						item.type !== "agent_message" ||
						item.recipient !== restored.recipient ||
						typeof item.id !== "string"
					)
						continue;
					(pending ??= new Map()).set(item.id, undefined);
					(replayed ??= new Set()).add(item.id);
				}
			}
			if (message.role === "user" || message.codexTurnId) inputTurnId = message.codexTurnId;
			previous = "first";
			continuation = false;
			continue;
		}
		continuation = false;
		if (message.stopReason === "aborted" || message.stopReason === "error") {
			if (message.codexPartialOutput) {
				previous = undefined;
				inputTurnId = undefined;
			} else if (previous === "first") previous = "abandoned";
			continue;
		}
		inputTurnId = undefined;
		const payload = acceptedHistory(message, model);
		const id =
			message.api === model.api && message.provider === model.provider ? supportedId(message.responseId) : undefined;
		if (payload?.codexInterrupted) {
			continuation = true;
			interrupted = id;
			if (previous === "first") previous = "abandoned";
			continue;
		}
		previous = id;
		if (pending && payload?.codexConsumedMail) {
			const historical = restored?.consumedBy.has(message.responseId ?? message.timestamp);
			for (const consumed of payload.codexConsumedMail) {
				if (!historical || !replayed?.has(consumed)) pending.delete(consumed);
			}
		}
	}
	const source = continuation ? interrupted : previous;
	const result: CodexSamplingSource = { startNewTurn: source === "first", inputTurnId };
	if (!internal) return result;
	if (pending?.size) result.mail = new PendingMail(pending, source, mutable, replayed);
	else if (source === "first") result.predecessorIds = [];
	else if (source && source !== "abandoned") result.predecessorIds = [source];
	return result;
}
