import type { Model, ProviderSessionState, StreamOptions } from "../types";
import { raceWithSignal } from "../utils/abort";
import { normalizeOpenAIPromptCacheKey } from "./openai-shared";

/** Durable upstream identity. The owning transcript and its local thread ID never rotate. */
export interface CodexGeneration {
	route: string;
	upstreamId: string;
	requests: number;
	/** The summarizer read the old history; do not send formal inference on that identity. */
	retire?: true;
}

export interface CodexRotationJournal {
	owner(): string;
	read(route: string): CodexGeneration | undefined;
	commit(owner: string, generation: CodexGeneration): Promise<void>;
	notify(): void;
}

type Pool = Map<string, ProviderSessionState>;
interface RotationState {
	journal?: CodexRotationJournal;
	memory?: Map<string, CodexGeneration>;
	readonly tails: Map<string, Promise<void>>;
}

const rotations = new WeakMap<Pool, RotationState>();

export function bindCodexRotation(pool: Pool, journal: CodexRotationJournal): void {
	rotations.set(pool, { journal, tails: new Map() });
}

/** Route scope excludes credentials and individual connection IDs. */
export function codexRotationRoute(model: Model): string {
	return Bun.hash
		.xxHash64(JSON.stringify([model.provider, model.baseUrl, model.requestModelId ?? model.id]))
		.toString(16);
}

/**
 * Serialize only requests spending the same generation budget. A rejected request releases its
 * place without advancing the durable count. A queued cancellation must not release its predecessor.
 */
async function enter(state: RotationState, key: string, signal?: AbortSignal): Promise<() => void> {
	const previous = state.tails.get(key);
	const next = Promise.withResolvers<void>();
	state.tails.set(key, next.promise);
	const release = () => {
		if (state.tails.get(key) === next.promise) state.tails.delete(key);
		next.resolve();
	};
	if (previous) {
		try {
			await raceWithSignal(previous, signal);
		} catch (error) {
			void previous.then(release);
			throw error;
		}
	}
	return release;
}

export interface CodexRequestLease {
	owner: string;
	upstreamId: string;
	commit(): Promise<void>;
	release(): void;
}

/** Only calls on the session's route share its counter. Standalone SDK sessions use their own pool. */
export async function acquireCodexRequest(
	model: Model,
	options: StreamOptions,
): Promise<CodexRequestLease | undefined> {
	const limit = model.maxRequests;
	const pool = options.providerSessionState;
	const id = normalizeOpenAIPromptCacheKey(options.sessionId);
	if (!limit || !pool || !id) return;
	let state = rotations.get(pool);
	if (!state) {
		state = { tails: new Map(), memory: new Map() };
		rotations.set(pool, state);
	}
	const { journal, memory } = state;
	const owner = journal?.owner() ?? options.parentSessionId ?? id;
	if (owner !== id && owner !== options.parentSessionId) return;
	const route = codexRotationRoute(model);
	const key = `${owner}\0${route}`;
	const release = await enter(state, key, options.signal);
	try {
		options.signal?.throwIfAborted();
		if (journal && journal.owner() !== owner) throw new Error("Codex session changed before dispatch");
		const prior = journal?.read(route) ?? memory?.get(key);
		const rotate = prior && (prior.retire || prior.requests >= limit);
		const upstreamId = rotate ? Bun.randomUUIDv7() : (prior?.upstreamId ?? owner);
		const requests = rotate ? 1 : (prior?.requests ?? 0) + 1;
		let committed = false;
		return {
			owner,
			upstreamId,
			async commit() {
				if (committed) return;
				committed = true;
				const generation = { route, upstreamId, requests };
				if (journal) await journal.commit(owner, generation);
				else memory?.set(key, generation);
				if (rotate && model.sessionRotationNotice && (!prior.retire || prior.requests >= limit)) journal?.notify();
			},
			release,
		};
	} catch (error) {
		release();
		throw error;
	}
}

/** Retire only the generation that actually served the summary, never a concurrent successor. */
export async function retireCodexGeneration(pool: Pool, owner: string, generation: CodexGeneration): Promise<void> {
	const state = rotations.get(pool);
	if (!state?.journal) return;
	const release = await enter(state, `${owner}\0${generation.route}`);
	try {
		const current = state.journal.read(generation.route);
		if (current?.upstreamId === generation.upstreamId && state.journal.owner() === owner) {
			await state.journal.commit(owner, { ...current, retire: true });
		}
	} finally {
		release();
	}
}
