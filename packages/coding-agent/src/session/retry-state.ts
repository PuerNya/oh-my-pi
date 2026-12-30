import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type {
	AssistantMessage,
	RetryDetails,
	RetryErrorEntry,
	RetryErrorGroup,
	RetrySummary,
	RetryVisit,
	RetryWaitSource,
} from "@oh-my-pi/pi-ai";
import { parseRateLimitReason } from "@oh-my-pi/pi-ai";
import * as AIError from "@oh-my-pi/pi-ai/error";
import { logger } from "@oh-my-pi/pi-utils";

export type { RetryDetails, RetryErrorEntry, RetryErrorGroup, RetrySummary, RetryVisit, RetryWaitSource };

/** Published at transitions, not on timer ticks. A target belongs to exactly one phase. */
export interface RetryProgress {
	readonly id: string;
	readonly target: string;
	readonly model: string;
	readonly completed: number;
	readonly phase: "waiting" | "preparing" | "running";
	readonly deadline?: number;
	readonly source?: RetryWaitSource;
	readonly groups: number;
}

function rawError(message: AssistantMessage): string {
	const text = message.errorMessage ?? "";
	const visit = message.retryVisit;
	return visit?.errorStart === undefined ? text : text.slice(visit.errorStart, visit.errorEnd);
}

function classify(message: AssistantMessage): RetryErrorGroup["kind"] {
	const text = message.errorClassificationMessage ?? rawError(message);
	switch (parseRateLimitReason(text)) {
		case "CONCURRENT_LIMIT":
			return "concurrency";
		case "MODEL_CAPACITY_EXHAUSTED":
			return message.errorStatus === 503 ? "http" : "capacity";
		case "INSUFFICIENT_G1_CREDITS_BALANCE":
		case "QUOTA_EXHAUSTED":
			return "quota";
		case "RATE_LIMIT_EXCEEDED":
			return "rate";
	}
	if (message.errorId !== undefined) {
		if (AIError.is(message.errorId, AIError.Flag.Timeout)) return "timeout";
		if (AIError.is(message.errorId, AIError.Flag.UsageLimit)) return "quota";
	}
	if (/\b(?:ETIMEDOUT|timed out|timeout)\b/i.test(text)) return "timeout";
	if (/\b(?:ECONNRESET|ECONNREFUSED|EPIPE|socket (?:closed|hang up)|connection (?:lost|closed|reset))\b/i.test(text))
		return "connection";
	return message.errorStatus ? "http" : "other";
}

function reasonKey(message: AssistantMessage): string {
	return (message.errorClassificationMessage ?? rawError(message))
		.replace(/\b(?:retry[-_ ]after(?:-ms)?|request[-_ ]?id|trace[-_ ]?id|timestamp)\s*[:=]\s*[^,;\s]+/gi, "")
		.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

class ErrorGroups {
	readonly #index = new Map<string, RetryErrorEntry[]>();
	readonly groups: RetryErrorGroup[] = [];
	add(message: AssistantMessage, visit: RetryVisit): RetryErrorEntry {
		const kind = classify(message);
		const status = message.errorStatus;
		const detail = kind === "other" || kind === "http" ? reasonKey(message) : "";
		const key = JSON.stringify([status, kind, message.errorId, detail]);
		let entries = this.#index.get(key);
		if (!entries) {
			entries = [];
			this.#index.set(key, entries);
			this.groups.push({ key: String(this.groups.length), kind, status, entries });
		}
		const entry = {
			ordinal: visit.ordinal,
			timestamp: message.timestamp,
			error: rawError(message),
			source: visit.source,
			waitMs: visit.waitMs,
		};
		entries.push(entry);
		return entry;
	}
}

/** Tracks request outcomes, never the scheduler's retry budget or provider-internal attempts. */
export class RetryVisits {
	readonly #listeners = new Set<(value: RetryProgress | undefined) => void>();
	#current?: {
		id: string;
		model: string;
		completed: number;
		errors: ErrorGroups;
		last?: { message: AssistantMessage; visit: RetryVisit; entry: RetryErrorEntry };
	};
	#progress?: RetryProgress;
	#settled?: RetryDetails;
	get lastError(): string | undefined {
		return this.#current?.last?.entry.error;
	}
	get lastSummary(): RetrySummary | undefined {
		return this.#settled?.summary;
	}
	get settled(): RetryDetails | undefined {
		return this.#settled;
	}
	reset(): void {
		this.#settled = undefined;
		this.#current = undefined;
		this.#publish(undefined);
	}
	get progress(): RetryProgress | undefined {
		return this.#progress;
	}
	get details(): RetryDetails | undefined {
		const v = this.#current;
		if (!v?.last) return undefined;
		return {
			summary: {
				id: v.id,
				model: v.model,
				completed: v.completed,
				outcome: "failed",
				groups: v.errors.groups.length,
			},
			groups: v.errors.groups,
		};
	}
	subscribe(listener: (value: RetryProgress | undefined) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}
	#publish(value: RetryProgress | undefined): void {
		if (this.#progress === value) return;
		this.#progress = value;
		for (const listener of this.#listeners) {
			try {
				listener(value);
			} catch (err) {
				logger.warn("Retry state listener failed", { error: String(err) });
			}
		}
	}
	begin(model: string): void {
		this.#current = { id: crypto.randomUUID(), model, completed: 0, errors: new ErrorGroups() };
	}
	failure(message: AssistantMessage): RetryVisit {
		const model = message.provider + "/" + message.model;
		if (!this.#current || this.#current.model !== model) this.begin(model);
		const v = this.#current!;
		if (v.last?.message === message) return v.last.visit;
		if (v.last) v.completed++;
		const visit = { id: v.id, ordinal: v.completed };
		v.last = { message, visit, entry: v.errors.add(message, visit) };
		return visit;
	}
	wait(delay: number, source: RetryWaitSource): RetryProgress {
		const v = this.#current!;
		if (v.last) {
			v.last.visit.source = v.last.entry.source = source;
			v.last.visit.waitMs = v.last.entry.waitMs = delay;
		}
		const state: RetryProgress = {
			id: v.id,
			model: v.model,
			target: crypto.randomUUID(),
			completed: v.completed,
			groups: v.errors.groups.length,
			phase: delay > 0 ? "waiting" : "preparing",
			...(delay > 0 ? { deadline: Date.now() + delay, source } : {}),
		};
		this.#publish(state);
		return state;
	}
	advance(phase: "preparing" | "running"): void {
		const state = this.#progress;
		if (!state || state.phase === phase || state.phase === "running") return;
		this.#publish({
			id: state.id,
			model: state.model,
			completed: state.completed,
			groups: state.groups,
			phase,
			target: crypto.randomUUID(),
		});
	}
	finish(outcome: RetrySummary["outcome"], to?: string): RetrySummary | undefined {
		const v = this.#current;
		this.#current = undefined;
		if (!v?.last) {
			this.#publish(undefined);
			return undefined;
		}
		const summary: RetrySummary = {
			id: v.id,
			model: v.model,
			completed: v.completed + Number(outcome === "recovered"),
			groups: v.errors.groups.length,
			outcome,
			...(to ? { to } : {}),
		};
		v.last.visit.summary = summary;
		this.#settled = { summary, groups: v.errors.groups };
		this.#publish(undefined);
		return summary;
	}
}

/** Older logs lack visit IDs. Require a complete run immediately followed by its recorded response. */
function legacyVisits(messages: readonly AgentMessage[]): Map<AssistantMessage, RetryVisit> {
	const visits = new Map<AssistantMessage, RetryVisit>();
	let start = -1;
	for (const [index, message] of messages.entries()) {
		if (message.role !== "assistant" || message.retryVisit) {
			start = -1;
			continue;
		}
		const marker = message.retryRecovery;
		if (
			message.stopReason === "error" &&
			marker?.status === "recovered" &&
			marker.recovery !== "model" &&
			marker.supersededBy?.responseId
		) {
			if (marker.attempt === 1) start = index;
			else if (start < 0 || marker.attempt !== index - start + 1) start = -1;
			continue;
		}
		const first = start;
		start = -1;
		if (
			first < 0 ||
			index - first < 2 ||
			!message.responseId ||
			message.stopReason === "error" ||
			message.stopReason === "aborted"
		)
			continue;
		const members: AssistantMessage[] = [];
		for (let j = first; j < index; j++) {
			const entry = messages[j];
			if (entry?.role !== "assistant" || entry.retryRecovery?.status !== "recovered") break;
			const ref = entry.retryRecovery.supersededBy;
			if (
				entry.provider !== message.provider ||
				entry.model !== message.model ||
				ref?.timestamp !== message.timestamp ||
				ref.responseId !== message.responseId ||
				ref.provider !== message.provider ||
				ref.model !== message.model
			)
				break;
			members.push(entry);
		}
		if (members.length !== index - first) continue;
		const id = `legacy:${message.responseId}:${first}`;
		for (const [ordinal, member] of members.entries()) {
			const visit: RetryVisit = { id, ordinal };
			if (ordinal === members.length - 1)
				visit.summary = {
					id,
					model: message.provider + "/" + message.model,
					outcome: "recovered",
					completed: members.length,
					groups: 0,
				};
			visits.set(member, visit);
		}
	}
	return visits;
}

/** Rebuild only presentation data on the selected branch. Never mutate provider context. */
export function retryProjections(messages: readonly AgentMessage[]): Map<AssistantMessage, AssistantMessage> {
	const result = new Map<AssistantMessage, AssistantMessage>();
	const legacy = legacyVisits(messages);
	const visits = new Map<string, { groups: ErrorGroups; messages: AssistantMessage[] }>();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		const visit = message.retryVisit ?? legacy.get(message);
		if (!visit) continue;
		let stored = visits.get(visit.id);
		if (!stored) {
			stored = { groups: new ErrorGroups(), messages: [] };
			visits.set(visit.id, stored);
		}
		stored.groups.add(message, visit);
		stored.messages.push(message);
		if (!visit.summary) continue;
		for (const member of stored.messages) {
			if (member === message)
				result.set(member, {
					...member,
					retryDetails: {
						summary: { ...visit.summary, groups: stored.groups.groups.length },
						groups: stored.groups.groups,
					},
				});
			else result.set(member, { ...member, errorMessage: undefined, retryRecovery: undefined, stopReason: "stop" });
		}
		visits.delete(visit.id);
	}
	return result;
}
