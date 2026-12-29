import { getSupportedEfforts, minimumSupportedEffort } from "@oh-my-pi/pi-catalog/model-thinking";
import { CODEX_COMPATIBLE_BASE_URL } from "./codex-compatible-url";
import { asRecord } from "@oh-my-pi/pi-utils";
import { CodexEffortHistory, type CodexEffortJournal, type CodexEffortUpdate } from "./codex-compatible-history";
import {
	codexAudioPart,
	codexAudioParts,
	hasCodexAudio,
	type CodexRejectedAudio,
	projectCodexRejectedAudio,
} from "./codex-compatible-rejected-audio";
import { type CodexInputContext, countCodexInputItems, usesCodexOpenAIProvider } from "./codex-compatible-input";
import {
	type CodexRequestOptions,
	codexWireEffort,
	type ReasoningConfig,
	requestedCodexWireEffort,
} from "./openai-codex/request-transformer";
import type { CodexCompactionContext, Message, Model, ProviderSessionState } from "../types";
import type {
	CodexProviderSessionState,
	OpenAICodexResponsesOptions,
	CodexTransport,
	CodexWebSocketSessionState,
	OpenAICodexWebSocketDebugStats,
} from "./codex-compatible-responses";
import { isOpenAICodexWebSocketPreferred } from "./openai-codex-transport";
import { releaseOpenAIEffortControlSession } from "./openai-configuration-update";
import { normalizeOpenAIPromptCacheKey } from "./openai-shared";

const CODEX_PROVIDER_SESSION_STATE_KEY = "codex-compatible-responses";

/** Optional, already sanitized workspace facts supplied by the host. The transport never probes Git. */
export type CodexWorkspaces = Readonly<
	Record<
		string,
		{
			associated_remote_urls?: Readonly<Record<string, string>>;
			latest_git_commit_hash?: string;
			has_changes?: boolean;
		}
	>
>;

/** Provenance of the installed transcript, independent of transport and cache identity. */
export interface CodexSessionOrigin {
	historyInitialization: "new" | "cleared" | "cold_resume" | "warm_fork" | "cold_fork" | "supplied_history";
	forkedFromThreadId?: string;
	parentThreadId?: string;
	agentName?: string;
	subagentKind?: "thread_spawn";
	parentTurnId?: string;
	rootTurnId?: string;
	/** Session-scoped features enabled by the host, not provider-supplied HTTP overrides. */
	experimentalFeatures?: readonly string[];
	usageAttribution?: "retain" | "exclude";
	workspaces?: CodexWorkspaces;
	preConnectWorkspaces?: CodexWorkspaces;
	toolNamespacesInfo?: Readonly<Record<string, unknown>>;
}

export interface CodexWindow {
	windowNumber: number;
	contextWindowId: string;
}

interface RestoredMail {
	recipient: string;
	nativeIds: Set<string>;
	consumedBy: Set<string | number>;
}

export interface CodexAudioRejections {
	provider: string;
	rejectedAudio: { id: string; digest: string; ordinal: number; reason: CodexRejectedAudio["reason"] }[];
}

interface CodexInputJournal extends CodexEffortJournal {
	readRejectedAudio?(provider: string): readonly CodexAudioRejections[] | undefined;
	commit(threadId: string, update?: CodexEffortUpdate | CodexAudioRejections): Promise<void>;
}

interface CodexHistoryBinding {
	sessionId: () => string;
	read: () => CodexWindow;
	readMail?: () => RestoredMail;
	journal?: CodexInputJournal;
	origin?: { sessionId: string; value: CodexSessionOrigin; restoredMail?: RestoredMail };
}

const historyBindings = new WeakMap<
	Map<string, ProviderSessionState> | CodexProviderSessionState,
	CodexHistoryBinding
>();

/** Bind the host journal to this session, never to an unrelated cursor sharing the provider map. */
export function bindCodexCompatibleHistory(
	providerSessionState: Map<string, ProviderSessionState>,
	sessionId: () => string,
	read: () => CodexWindow,
	readMail?: () => RestoredMail,
	journal?: CodexInputJournal,
): void {
	historyBindings.set(providerSessionState, { sessionId, read, readMail, journal });
}

export function codexEffortJournal(
	state: Map<string, ProviderSessionState> | undefined,
	threadId: string,
): CodexInputJournal | undefined {
	const binding = state && historyBindings.get(state);
	return binding && normalizeOpenAIPromptCacheKey(binding.sessionId()) === threadId ? binding.journal : undefined;
}

function audioDigest(part: unknown): string | undefined {
	const block = codexAudioPart(part);
	if (!block) return undefined;
	const hash = new Bun.CryptoHasher("sha256");
	if (typeof block.audio_url === "string") {
		hash
			.update(String(block.type))
			.update(JSON.stringify(block.format ?? null))
			.update(block.audio_url);
	} else hash.update(JSON.stringify(block));
	return hash.digest("hex");
}

/** Persist identities only. A hook can reorder the request; positional edits alone are not replayable. */
export async function recordCodexRejectedAudio(
	state: Map<string, ProviderSessionState> | undefined,
	sessionId: string | undefined,
	provider: string,
	input: readonly unknown[],
	edits: readonly CodexRejectedAudio[],
): Promise<void> {
	const thread = normalizeOpenAIPromptCacheKey(sessionId);
	if (!thread) return;
	const journal = codexEffortJournal(state, thread);
	if (!journal?.readRejectedAudio) return;
	const rejectedAudio: CodexAudioRejections["rejectedAudio"] = [];
	for (const { itemIndex, partIndex, reason } of edits) {
		const item = asRecord(input[itemIndex]);
		if (!item || typeof item.id !== "string" || !item.id) continue;
		const parts = codexAudioParts(item);
		if (!parts) continue;
		const digest = audioDigest(parts[partIndex]);
		if (!digest) continue;
		let ordinal = 0;
		for (let i = 0; i < partIndex; i++) if (audioDigest(parts[i]) === digest) ordinal++;
		rejectedAudio.push({ id: item.id, digest, ordinal, reason });
	}
	if (rejectedAudio.length) await journal.commit(thread, { provider, rejectedAudio });
}

/** Each rejection was observed after the previous batch, not at its original transcript indices. */
export function replayCodexRejectedAudio<T>(
	state: Map<string, ProviderSessionState> | undefined,
	thread: string,
	provider: string,
	input: T[],
): T[] {
	const journal = codexEffortJournal(state, normalizeOpenAIPromptCacheKey(thread) ?? "");
	if (!journal?.readRejectedAudio || !hasCodexAudio(input)) return input;
	const batches = journal.readRejectedAudio(provider);
	if (!batches) return input;
	for (const batch of batches) {
		const edits: CodexRejectedAudio[] = [];
		for (const { id, digest, ordinal, reason } of batch.rejectedAudio) {
			const itemIndex = input.findIndex(item => asRecord(item)?.id === id);
			if (itemIndex < 0) continue;
			const parts = codexAudioParts(asRecord(input[itemIndex])!);
			if (!parts) continue;
			let seen = 0;
			const partIndex = parts.findIndex(part => audioDigest(part) === digest && seen++ === ordinal);
			if (partIndex >= 0) edits.push({ itemIndex, partIndex, reason });
		}
		if (edits.length) input = projectCodexRejectedAudio(input, edits);
	}
	return input;
}

/** Resolve the same reasoning controls for dispatch and context maintenance. */
export function codexReasoningControls(
	model: Model<"codex-compatible-responses">,
	options: Pick<OpenAICodexResponsesOptions, "reasoning" | "disableReasoning" | "forceReasoningOff"> | undefined,
): Pick<CodexRequestOptions, "reasoningEffort" | "reasoningOff"> {
	if (options?.forceReasoningOff) return { reasoningOff: true };
	if (!options?.disableReasoning) return { reasoningEffort: options?.reasoning ?? model.thinking?.defaultLevel };
	if (model.reasoning && model.compat.reasoningDisableMode === "none-effort") return { reasoningOff: true };
	return { reasoningEffort: minimumSupportedEffort(model) };
}

/** Keep the live pin only while the model can still serve it. */
export function codexEffortBase(
	model: Model<"codex-compatible-responses">,
	pin: ReasoningConfig["effort"] | undefined,
	requested: ReasoningConfig["effort"],
): { pinned: boolean; base: ReasoningConfig["effort"] } {
	const levels = getSupportedEfforts(model);
	const pinned =
		pin !== undefined &&
		(pin === requested || !levels.length || levels.some(level => codexWireEffort(model, level) === pin));
	return { pinned, base: pinned ? pin : requested };
}

/** Count main-turn updates against a snapshot without opening a session or touching its effort pin. */
export function countCodexTurnItems(
	model: Model,
	messages: readonly Message[],
	options: Pick<
		OpenAICodexResponsesOptions,
		"reasoning" | "disableReasoning" | "forceReasoningOff" | "sessionId" | "providerSessionState"
	>,
): number {
	if (model.api !== "codex-compatible-responses" || !usesCodexOpenAIProvider(model))
		return countCodexInputItems(model, messages);
	const codex = model as Model<"codex-compatible-responses">;
	if (!codex.compat.supportsConfigurationUpdate || codex.reasoningMode === "pro")
		return countCodexInputItems(model, messages);
	const thread = normalizeOpenAIPromptCacheKey(options.sessionId) ?? "";
	const state = options.providerSessionState;
	const history = codexEffortHistory(model, messages, thread, state, "snapshot");
	const controls = codexReasoningControls(codex, options);
	const effort = controls.reasoningOff ? "none" : controls.reasoningEffort;
	return countCodexInputItems(model, messages, {
		history,
		plan(input) {
			if (effort === undefined) return;
			const selected = requestedCodexWireEffort(codex, effort);
			const key = `${model.id}\u0000${thread}`;
			const pin = state && peekCodexProviderSessionState(state)?.effortControls.get(key)?.baseEffort;
			const { pinned, base } = codexEffortBase(codex, pin, selected);
			history.plan(input, base, selected, pinned, thread);
		},
	});
}

/** A compaction can replay the active branch, but cannot record a selection on its behalf. */
export function codexEffortHistory(
	model: Model,
	messages: readonly Message[],
	threadId: string,
	state: Map<string, ProviderSessionState> | undefined,
	access: "sample" | "snapshot" | "detached",
): CodexEffortHistory {
	const session = state && peekCodexProviderSessionState(state)?.metadataSessions.get(threadId);
	const rewrite = messages.findLast(message => message.role === "user" && message.historyRewriteAt !== undefined);
	const window = rewrite?.timestamp ?? (session?.windowNumber ? session.contextWindowId : undefined);
	const journal = access === "detached" || !messages.length ? undefined : codexEffortJournal(state, threadId);
	return new CodexEffortHistory(window, journal, model.provider, access === "snapshot");
}

export interface CodexMetadataSessionState {
	sessionId: string;
	threadId: string;
	windowNumber: number;
	contextWindowId: string;
	origin?: CodexSessionOrigin;
	restoredMail?: RestoredMail;
	turnId?: string;
	rootTurnId?: string;
	turnStartedAtUnixMs?: number;
	compactionOperationId?: string;
	reuseTurnForNextRequest?: boolean;
	turnStates: Map<string, { value?: string }>;
}

export function getOrCreateCodexMetadataSessionState(
	sessionId: string,
	providerState: CodexProviderSessionState | undefined,
): CodexMetadataSessionState {
	const existing = providerState?.metadataSessions.get(sessionId);
	if (existing) return existing;
	const binding = providerState && historyBindings.get(providerState);
	const window =
		binding && normalizeOpenAIPromptCacheKey(binding.sessionId()) === sessionId ? binding.read() : undefined;
	const created: CodexMetadataSessionState = {
		sessionId,
		threadId: sessionId,
		windowNumber: window?.windowNumber ?? 0,
		contextWindowId: window?.contextWindowId ?? Bun.randomUUIDv7(),
		origin: binding?.origin?.sessionId === sessionId ? binding.origin.value : undefined,
		restoredMail: binding?.origin?.sessionId === sessionId ? binding.origin.restoredMail : undefined,
		turnStates: new Map(),
	};
	providerState?.metadataSessions.set(sessionId, created);
	return created;
}

export function createCodexInputContext(
	model: Model,
	options?: { sessionId?: string; providerSessionState?: Map<string, ProviderSessionState> },
): CodexInputContext {
	const threadId = normalizeOpenAIPromptCacheKey(options?.sessionId) ?? crypto.randomUUID();
	// SessionManager mints UUIDv7 thread IDs. Injected instructions have no timestamp of their own.
	const started = /^([\da-f]{8})-([\da-f]{4})-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.exec(threadId);
	return {
		threadId,
		internal: usesCodexOpenAIProvider(model),
		historyStartedAt: started ? Number.parseInt(started[1] + started[2], 16) : undefined,
	};
}

export function setCodexCompatibleSessionOrigin(
	providerSessionState: Map<string, ProviderSessionState>,
	sessionId: string,
	origin: CodexSessionOrigin,
): void {
	const id = normalizeOpenAIPromptCacheKey(sessionId);
	if (!id) return;
	const binding = historyBindings.get(providerSessionState);
	const restoredMail =
		origin.historyInitialization !== "new" && origin.historyInitialization !== "cleared"
			? binding?.readMail?.()
			: undefined;
	if (binding) binding.origin = { sessionId: id, value: origin, restoredMail };
	const session = getOrCreateCodexMetadataSessionState(id, getCodexProviderSessionState(providerSessionState));
	session.origin = origin;
	session.restoredMail = restoredMail;
}

/** Capture the actual parent turn at spawn, before the parent can advance. */
export function getCodexCompatibleTurnIdentity(
	providerSessionState: Map<string, ProviderSessionState>,
	sessionId: string,
): { turnId: string; rootTurnId: string } | undefined {
	const id = normalizeOpenAIPromptCacheKey(sessionId);
	if (!id) return undefined;
	const state = peekCodexProviderSessionState(providerSessionState)?.metadataSessions.get(id);
	if (!state?.turnId) return undefined;
	return { turnId: state.turnId, rootTurnId: state.rootTurnId ?? state.turnId };
}

/** Live Codex session state to preserve after a successful history rewrite. */
export interface OpenAICodexCompactionResetOptions {
	providerSessionState?: Map<string, ProviderSessionState>;
	sessionId?: string;
	compaction: CodexCompactionContext;
	window?: CodexWindow;
}

/**
 * Invalidate Codex history-dependent transport state after compaction while
 * retaining the session identity and live connection.
 */
export function resetOpenAICodexHistoryAfterCompaction(options: OpenAICodexCompactionResetOptions): void {
	const providerState = options.providerSessionState?.get(CODEX_PROVIDER_SESSION_STATE_KEY);
	if (!isCodexProviderSessionState(providerState)) return;
	for (const websocketState of providerState.webSocketSessions.values()) {
		resetCodexWebSocketAppendState(websocketState);
	}
	const sessionId = normalizeOpenAIPromptCacheKey(options.sessionId);
	if (!sessionId) return;
	releaseOpenAIEffortControlSession(providerState.effortControls, sessionId);
	const metadataSession = providerState.metadataSessions.get(sessionId);
	if (!metadataSession) return;
	metadataSession.windowNumber = options.window?.windowNumber ?? metadataSession.windowNumber + 1;
	metadataSession.contextWindowId = options.window?.contextWindowId ?? Bun.randomUUIDv7();
	metadataSession.compactionOperationId = undefined;
	metadataSession.reuseTurnForNextRequest = options.compaction.phase !== "standalone_turn";
}

/** Create isolated Codex transport state for a session or compaction request. */
export function createCodexProviderSessionState(): CodexProviderSessionState {
	const state: CodexProviderSessionState = {
		webSocketSessions: new Map(),
		webSocketPublicToPrivate: new Map(),
		metadataSessions: new Map(),
		effortControls: new Map(),
		livePrefixes: new Map(),
		releaseSession: sessionId => {
			const normalizedSessionId = normalizeOpenAIPromptCacheKey(sessionId);
			if (!normalizedSessionId) return;
			for (const [key, session] of state.webSocketSessions) {
				if (session.sessionId !== normalizedSessionId) continue;
				session.connection?.close("session_disposed");
				state.webSocketSessions.delete(key);
				for (const [publicKey, privateKey] of state.webSocketPublicToPrivate) {
					if (privateKey === key) state.webSocketPublicToPrivate.delete(publicKey);
				}
			}
			for (const [key, entry] of state.livePrefixes) {
				if (entry.sessionId === normalizedSessionId) state.livePrefixes.delete(key);
			}
			state.metadataSessions.delete(normalizedSessionId);
			releaseOpenAIEffortControlSession(state.effortControls, normalizedSessionId);
		},
		close: () => {
			for (const session of state.webSocketSessions.values()) {
				session.connection?.close("session_disposed");
			}
			state.webSocketSessions.clear();
			state.webSocketPublicToPrivate.clear();
			state.metadataSessions.clear();
			state.effortControls.clear();
			state.livePrefixes.clear();
		},
	};
	return state;
}

function isCodexProviderSessionState(state: ProviderSessionState | undefined): state is CodexProviderSessionState {
	return (
		state !== undefined &&
		"webSocketSessions" in state &&
		state.webSocketSessions instanceof Map &&
		"webSocketPublicToPrivate" in state &&
		state.webSocketPublicToPrivate instanceof Map &&
		"metadataSessions" in state &&
		state.metadataSessions instanceof Map &&
		"effortControls" in state &&
		state.effortControls instanceof Map
	);
}

/** The Codex state a session's requests already created, without creating one. */
export function peekCodexProviderSessionState(
	providerSessionState: Map<string, ProviderSessionState>,
): CodexProviderSessionState | undefined {
	const existing = providerSessionState.get(CODEX_PROVIDER_SESSION_STATE_KEY);
	return isCodexProviderSessionState(existing) ? existing : undefined;
}

/** Return or initialize the Codex state shared by a session's streaming requests. */
export function getCodexProviderSessionState(
	providerSessionState: Map<string, ProviderSessionState> | undefined,
): CodexProviderSessionState | undefined {
	if (!providerSessionState) return undefined;
	const existing = providerSessionState.get(CODEX_PROVIDER_SESSION_STATE_KEY);
	if (isCodexProviderSessionState(existing)) return existing;
	const created = createCodexProviderSessionState();
	const binding = historyBindings.get(providerSessionState);
	if (binding) historyBindings.set(created, binding);
	providerSessionState.set(CODEX_PROVIDER_SESSION_STATE_KEY, created);
	return created;
}

/** Forget append baselines after a history rewrite without closing the live connection. */
export function resetCodexWebSocketAppendState(state: CodexWebSocketSessionState): void {
	state.canAppend = false;
	state.lastRequest = undefined;
	state.lastResponseId = undefined;
	state.lastResponseItems = undefined;
}

/** Current Codex transport selection and connection status for host diagnostics. */
export interface OpenAICodexTransportDetails {
	websocketPreferred: boolean;
	lastTransport?: CodexTransport;
	websocketDisabled: boolean;
	websocketConnected: boolean;
	fallbackCount: number;
	canAppend: boolean;
	prewarmed: boolean;
	hasSessionState: boolean;
	hasTurnState: boolean;
	lastFallbackAt?: number;
}

/** Prewarmed prefixes and deltas belong to the client identity that sent them. */
export function codexGatewaySessionKey(
	baseUrl: string,
	model: Model<"codex-compatible-responses">,
	sessionId: string,
): string {
	return `${model.strictMode ? "strict:" : ""}${baseUrl}:${model.id}:${sessionId}`;
}

function getCodexWebSocketStateForPublicSession(
	model: Model<"codex-compatible-responses">,
	options:
		| {
				sessionId?: string;
				baseUrl?: string;
				providerSessionState?: Map<string, ProviderSessionState>;
		  }
		| undefined,
): CodexWebSocketSessionState | undefined {
	const baseUrl = options?.baseUrl || model.baseUrl || CODEX_COMPATIBLE_BASE_URL;
	const providerSessionState = getCodexProviderSessionState(options?.providerSessionState);
	const normalizedSessionId = normalizeOpenAIPromptCacheKey(options?.sessionId);
	const publicSessionKey = normalizedSessionId
		? codexGatewaySessionKey(baseUrl, model, normalizedSessionId)
		: undefined;
	const privateSessionKey = publicSessionKey
		? providerSessionState?.webSocketPublicToPrivate.get(publicSessionKey)
		: undefined;
	return privateSessionKey ? providerSessionState?.webSocketSessions.get(privateSessionKey) : undefined;
}

export function getOpenAICodexWebSocketDebugStats(
	model: Model<"codex-compatible-responses">,
	options?: {
		sessionId?: string;
		baseUrl?: string;
		providerSessionState?: Map<string, ProviderSessionState>;
	},
): OpenAICodexWebSocketDebugStats | undefined {
	const stats = getCodexWebSocketStateForPublicSession(model, options)?.stats;
	return stats ? { ...stats } : undefined;
}

export function getOpenAICodexTransportDetails(
	model: Model<"codex-compatible-responses">,
	options?: {
		sessionId?: string;
		baseUrl?: string;
		preferWebsockets?: boolean;
		providerSessionState?: Map<string, ProviderSessionState>;
	},
): OpenAICodexTransportDetails {
	const websocketPreferred = isOpenAICodexWebSocketPreferred(model, {
		preferWebsockets: options?.preferWebsockets,
	});
	const state = getCodexWebSocketStateForPublicSession(model, options);
	const providerSessionState = getCodexProviderSessionState(options?.providerSessionState);
	const sessionId = normalizeOpenAIPromptCacheKey(options?.sessionId);
	let hasTurnState = false;
	if (sessionId) {
		const metadataSession = providerSessionState?.metadataSessions.get(sessionId);
		if (metadataSession) {
			for (const cell of metadataSession.turnStates.values()) {
				if (cell.value === undefined) continue;
				hasTurnState = true;
				break;
			}
		}
	}

	return {
		websocketPreferred,
		lastTransport: state?.lastTransport,
		websocketDisabled: state?.disableWebsocket ?? false,
		websocketConnected: state?.connection?.isOpen() ?? false,
		fallbackCount: state?.fallbackCount ?? 0,
		canAppend: state?.canAppend ?? false,
		prewarmed: state?.prewarmed ?? false,
		hasSessionState: state !== undefined,
		hasTurnState,
		lastFallbackAt: state?.lastFallbackAt,
	};
}
