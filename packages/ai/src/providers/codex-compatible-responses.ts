import { scheduler } from "node:timers/promises";
import { type } from "@oh-my-pi/omptype";
import { getSupportedEfforts, minimumSupportedEffort } from "@oh-my-pi/pi-catalog/model-thinking";
import { calculateCost } from "@oh-my-pi/pi-catalog/models";
import {
	applyCodexRequestHeaders,
	isOfficialCodexApiUrl,
	OPENAI_HEADER_VALUES,
	OPENAI_HEADERS,
} from "@oh-my-pi/pi-catalog/wire/codex";
import { NO_AUTH_SENTINEL } from "../auth-retry";
import {
	$env,
	$flag,
	asRecord,
	toError,
	cloneJsonTree,
	type FetchRetry,
	fetchWithRetry,
	getInstallId,
	logger,
	readSseJson,
	structuredCloneJSON,
} from "@oh-my-pi/pi-utils";
import { LRUCache } from "@oh-my-pi/pi-utils/lru";
import * as AIError from "../error";
import { parseToolCallArguments, replayableToolCallArguments } from "../utils/tool-call-arguments";
import { getEnvApiKey } from "../env-api-key";
import type {
	AssistantMessage,
	CodexCompactionRequestContext,
	Context,
	FetchImpl,
	Model,
	ProviderSessionState,
	RawSseEvent,
	ReasoningSummary,
	ServiceTier,
	StreamFunction,
	StreamOptions,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
	ToolChoice,
	ToolResultMessage,
	Usage,
	UserMessage,
} from "../types";
import { getPremiumServiceTierRequests, parseServiceTier, serviceTierOffersByAccount } from "../types";
import {
	clampOpenAIResponsesImageDetailForReplay,
	createOpenAIResponsesHistoryPayload,
	dropMalformedOpenAIResponsesToolCalls,
	getOpenAIResponsesHistoryItems,
	getOpenAIResponsesHistoryPayload,
	normalizeSystemPrompts,
	resolveCacheAffinitySessionId,
	resolveCacheRetention,
	sanitizeOpenAIResponsesAssistantFallbackItemsForReplay,
	sanitizeOpenAIResponsesAssistantHistoryItemsForReplay,
	stripOpenAIResponsesComputerLinkedReasoningIdsForReplay,
} from "../utils";
import { clearStreamingPartialJson, kStreamingLastParseLen, kStreamingPartialJson } from "../utils/block-symbols";
import { hasVisibleAssistantContent } from "../utils/empty-completion-retry";
import { rawSseEvent } from "../utils/sse-debug";
import { AssistantMessageEventStream } from "../utils/event-stream";
import { escapeHarmonyControlTokens, isHarmonyDialectModel } from "../utils/harmony-leak";
import { ToolInputLoopDetector } from "../utils/tool-input-loop";
import type { RawHttpRequestDump } from "../utils/http-inspector";
import {
	armPreResponseTimeout,
	getOpenAIStreamFirstEventTimeoutMs,
	getOpenAIStreamIdleTimeoutMs,
	iterateWithIdleTimeout,
} from "../utils/idle-iterator";
import { raceWithSignal } from "../utils/abort";
import { withResolvedHeaders } from "../utils/model-headers";
import { getProxyForUrl } from "../utils/proxy";
import { notifyProviderResponse } from "../utils/provider-response";
import { prepareCodexHttpBody } from "../utils/request-compression";
import { getHeadersFromError, getRetryAfterMsFromHeaders, type HeadersLike } from "../utils/retry-after";
import { adaptSchemaForStrict, NO_STRICT, sanitizeSchemaForOpenAIResponses, toolWireSchema } from "../utils/schema";
import { toWebSocketHeaders, toWebSocketUrl } from "../utils/websocket";
import { notifyProviderRetry } from "../utils/retry-wait";
import { mergeHeaders } from "./anthropic-headers";
import { customToolInput, wireGrammarDefinition } from "./grammar";
import {
	applyCodexClientHeaders,
	applyCodexGatewayBody,
	codexBackendAccount,
	codexBetaFeatures,
	codexOriginator,
} from "./codex-compatible-headers";
import {
	boundedCodexTurnMetadata,
	isReservedCodexMetadataKey,
	validateCodexExtraMetadata,
} from "./codex-compatible-metadata";
import {
	type CodexInputContext,
	CodexResultKinds,
	codexSdkCallId,
	codexHistoryMessage,
	codexInputMessage,
	codexPrefixId,
	codexRequestPolicy,
	stampCodexResult,
	normalizeCodexUpdates,
	reserveCodexHistoryPosition,
	usesCodexOpenAIProvider,
	projectCodexReplayItem,
} from "./codex-compatible-input";
import { type CodexEffortHistory, type CodexSamplingSource, codexSamplingSource } from "./codex-compatible-history";
import { acquireCodexRequest, type CodexRequestLease } from "./codex-compatible-rotation";
import { isValidJsonSchema } from "../utils/schema";
import { CodexItemTurns, stampCodexAssistantItems } from "./codex-compatible-items";
import { CODEX_COMPATIBLE_BASE_URL, resolveCodexResponsesUrl } from "./codex-compatible-url";
export * from "./codex-compatible-url";
import {
	type CodexLiteShapedBody,
	type CodexReasoningContext,
	type CodexRequestOptions,
	type InputItem,
	type ReasoningConfig,
	codexWireEffort,
	lowestCodexWireEffort,
	type RequestBody,
	resolveCodexResponsesLite,
	normalizeForeignCodexToolCallId,
	transformRequestBody,
	withCodexRoutingFieldsFirst,
} from "./openai-codex/request-transformer";
import { applyCodexAccessPrograms, dropRejectedCodexAccessPrograms } from "./openai-codex/access-programs";
import {
	type CodexAcceptedSteer,
	type CodexSteerAck,
	CodexSteerPump,
	planSteeredRequest,
	toSteerInputItems,
} from "./openai-codex/live-steering";
import { CodexApiError } from "./openai-codex/response-handler";
import { getCodexAttestationHeader } from "./openai-codex-attestation";
import { applyFinalizeResult, stampStreamTiming } from "./assistant-stream";
export { createOpenAICodexCompactionRequestContext } from "./openai-codex-compaction";
import { codexGatewayWebSocketPreference } from "./openai-codex-transport";
import { extractOpenAIWireCacheRoot, type OpenAICursorRole } from "./openai-wire-prefix";
import {
	type CodexMetadataSessionState,
	codexEffortHistory,
	replayCodexRejectedAudio,
	createCodexInputContext,
	createCodexProviderSessionState,
	getOrCreateCodexMetadataSessionState,
	getCodexProviderSessionState,
	peekCodexProviderSessionState,
	recordCodexRejectedAudio,
	resetCodexWebSocketAppendState,
} from "./codex-compatible-state";
import {
	CodexAudioRecovery,
	codexAudioFailure,
	hasCodexAudio,
	markCodexAudioFailure,
	projectCodexRejectedAudio,
} from "./codex-compatible-rejected-audio";
export { setCodexAttestationProvider } from "./openai-codex-attestation";
export type { CodexAttestationProvider } from "./openai-codex-attestation";
import {
	type OpenAIEffortControlState,
	releaseOpenAIEffortControlSession,
	resolveOpenAIEffortControlState,
} from "./openai-configuration-update";
import type {
	ResponseComputerToolCall,
	ResponseCustomToolCall,
	ResponseFunctionToolCall,
	ResponseInput,
	ResponseInputContent,
	ResponseOutputItem,
	ResponseOutputMessage,
	ResponseReasoningItem,
	ResponseStatus,
	ResponseVideoMetadataCall,
	ResponseVideoReadCall,
} from "./openai-responses-wire";
import {
	accumulateCustomToolCallInputDelta,
	accumulateToolCallArgumentsDelta,
	appendMessageContentPart,
	appendMessageTextDelta,
	appendReasoningSummaryPart,
	appendReasoningSummaryPartDone,
	appendReasoningSummaryTextDelta,
	appendResponsesImageResult,
	appendResponsesToolResultMessages,
	applyOpenAIServiceTier,
	applyReasoningSummaryDone,
	buildCodexCompatibleDeltaInput,
	computerCallMetadata,
	convertResponsesAssistantMessage,
	convertResponsesInputContent,
	createSequentialCutoffSummaryState,
	encodeResponsesToolCallId,
	encodeTextSignatureV1,
	escapeReplayedControlTokens,
	finalizeCustomToolCallInputDone,
	finalizeMessageText,
	finalizePendingResponsesToolCalls,
	isOpenAIResponsesStalePreviousResponseError,
	finalizeReasoningThinking,
	finalizeToolCallArgumentsDone,
	getOpenAIPromptCacheKey,
	hasExecutableIncompleteResponsesToolCalls,
	hasResponsesVideoItems,
	mapOpenAIResponsesStopReason,
	modelSupportsVideoRead,
	normalizeOpenAIPromptCacheKey,
	pickUnrecordedResponsesToolCalls,
	populateResponsesUsageFromResponse,
	parseAssistantMessagePhase,
	recordResponsesInputTransformations,
	promoteResponsesToolUseStopReason,
	type ResponsesCacheWriteTtlDetails,
	type ResponsesVideoCallIds,
	settleReasoningSummary,
	type SequentialCutoffSummaryState,
	computerCallStreamingBlock,
	customToolCallStreamingBlock,
	functionCallStreamingBlock,
	scaleUsageCost,
	videoMetadataCallMetadata,
	videoMetadataCallStreamingBlock,
	videoMetadataToolArgs,
	videoReadCallMetadata,
	videoReadCallStreamingBlock,
	videoReadToolArgs,
} from "./openai-shared";
import {
	isResponsesWebSocketProgressEvent,
	ResponsesWebSocketConnection,
	ResponsesWebSocketTransportError,
} from "./responses-websocket-connection";
import { redactSensitiveInObject, transformMessages } from "./transform-messages";

export interface OpenAICodexResponsesOptions extends StreamOptions {
	reasoning?: CodexRequestOptions["reasoningEffort"];
	/**
	 * Run with the least reasoning the model allows; takes precedence over
	 * `reasoning`. Sends the `none` tier where the catalog's disable mode is
	 * `none-effort`, else the model's lowest supported effort.
	 */
	disableReasoning?: boolean;
	reasoningSummary?: ReasoningSummary | null;
	/** The model's Lite mode determines the wire context. */
	reasoningContext?: CodexReasoningContext;
	textVerbosity?: "low" | "medium" | "high";
	codexMode?: boolean;
	toolChoice?: ToolChoice;
	preferWebsockets?: boolean;
	serviceTier?: ServiceTier;
	/**
	 * Override the model's Responses Lite mode. Compaction uses the same resolved shape.
	 */
	responsesLite?: boolean;
	/**
	 * Additional fields embedded in the canonical
	 * `client_metadata["x-codex-turn-metadata"]` JSON blob. Codex limits and
	 * reserved keys apply; extras are never emitted as top-level metadata fields.
	 */
	clientMetadata?: Record<string, string>;
	/**
	 * Turn id of the initiating (parent) Codex turn for nested requests such as
	 * subagent spawns (codex-rs `parent_turn_id`, #35835). Emitted both as the
	 * flat `client_metadata.parent_turn_id` key and inside the
	 * `x-codex-turn-metadata` JSON blob; blank values are ignored. The key is
	 * reserved: `clientMetadata` extras cannot supply it.
	 */
	parentTurnId?: string;
	/**
	 * Invoked when the server streams a `response.metadata` event carrying
	 * ChatGPT moderation metadata (`metadata.openai_chatgpt_moderation_metadata`)
	 * for first-party presentation parity. Diagnostic observer: failures are
	 * swallowed and must not alter the stream.
	 */
	onModerationMetadata?: (metadata: unknown) => void;
}

/** Raw V2 compaction body accepted by the Codex transport selector. */
export interface OpenAICodexCompactionBody extends CodexLiteShapedBody {
	model: string;
	[key: string]: unknown;
}

/** Transport controls for a provider-native Codex V2 compaction stream. */
export interface OpenAICodexCompactionStreamOptions extends Omit<OpenAICodexResponsesOptions, "responsesLite"> {
	apiKey: string;
	/** Resolved Responses Lite mode matching the constructed compaction body (never re-derived at send time). */
	responsesLite: boolean;
	/** Explicit cursor isolation choice (`true` for background speculation, `false` for blocking foreground compaction). */
	isolateCompactionTransport: boolean;
	/** Replay a post-send WebSocket drop over SSE (false when binary media would bust image caching across transports). */
	allowPostSendSseReplay?: boolean;
}

/** Inputs for synthesizing Codex request identity outside the normal stream path. */
export interface OpenAICodexCompatibilityMetadataOptions {
	sessionId?: string;
	/** Inherited prompt-cache route of a fork; see {@link OpenAICodexResponsesOptions.cacheAffinitySessionId}. */
	cacheAffinitySessionId?: string;
	providerSessionState?: Map<string, ProviderSessionState>;
	requestKind: OpenAICodexRequestKind;
	compaction?: CodexCompactionRequestContext;
	startNewTurn?: boolean;
	turnStartedAtUnixMs?: number;
	clientMetadata?: Readonly<Record<string, string>>;
	/** Parent Codex turn id for nested requests; see {@link OpenAICodexResponsesOptions.parentTurnId}. */
	parentTurnId?: string;
	/** Add the direct installation header required by `/responses/compact`. */
	includeInstallationHeader?: boolean;
}

/** Canonical Codex body metadata and compatibility headers for one request. */
export interface OpenAICodexCompatibilityMetadata {
	clientMetadata: Record<string, string>;
	headers: Record<string, string>;
}

const CODEX_DEBUG = $flag("PI_CODEX_DEBUG");
const CODEX_MAX_RETRIES = 5;
const CODEX_RETRY_DELAY_MS = 500;

function resolveCodexSseMaxAttempts(value: number | undefined): number {
	if (value === undefined) return CODEX_MAX_RETRIES + 1;
	if (!Number.isFinite(value)) return 1;
	return Math.max(1, Math.trunc(value));
}
const CODEX_WEBSOCKET_CONNECT_TIMEOUT_MS = 10000;
const CODEX_WEBSOCKET_PING_INTERVAL_MS = Number($env.PI_CODEX_WEBSOCKET_PING_INTERVAL_MS || 10_000);
const CODEX_WEBSOCKET_PONG_TIMEOUT_MS = Number($env.PI_CODEX_WEBSOCKET_PONG_TIMEOUT_MS || 60_000);
const CODEX_WEBSOCKET_MESSAGE_QUEUE_CAPACITY = Number($env.PI_CODEX_WEBSOCKET_MESSAGE_QUEUE_CAPACITY || 4096);
/**
 * Maximum quiet period (no inbound frames AND no observed pong) we'll trust a
 * reused WebSocket for before forcing a fresh handshake. Codex backends and
 * intermediaries occasionally evict idle sockets server-side without sending a
 * FIN, leaving the local `readyState` as OPEN while the next `send()` becomes a
 * write into a half-open buffer. Reusing such a socket parks the next request
 * at `#nextMessage` until the first-event/idle timeout fires (issue #1450). The
 * heartbeat below also catches dead sockets, but only after `pongTimeoutMs`
 * (default 60s) and only while a request is active — this gate closes the door
 * earlier and even when the gap between requests is purely client-side (tool
 * execution, user typing, etc.). Set `PI_CODEX_WEBSOCKET_MAX_IDLE_REUSE_MS=0`
 * to disable.
 */
const CODEX_WEBSOCKET_MAX_IDLE_REUSE_MS = Number($env.PI_CODEX_WEBSOCKET_MAX_IDLE_REUSE_MS || 30_000);
/**
 * Steady-state liveness ceiling for the Codex WebSocket transport. Distinct from
 * the OMP-wide stream watchdog removed in #1392: a WebSocket can stay TCP-open
 * indefinitely without exchanging frames (server crash after upgrade, half-open
 * network path), so we still need a transport-internal cap to detect those
 * states and trigger the WS→SSE fallback. Only applies AFTER the first event
 * has arrived — slow first-token paths wait as long as the caller permits.
 */
const CODEX_WEBSOCKET_IDLE_TIMEOUT_MS = Number($env.PI_CODEX_WEBSOCKET_IDLE_TIMEOUT_MS || 300_000);
/**
 * Maximum wait for the first WebSocket event before falling back to SSE.
 * Unlike a stream watchdog, this triggers a transport switch (not a request
 * failure) — the outer retry loop catches the timeout error and re-runs on
 * SSE. Generous default so legitimately slow first-token providers still get
 * a chance on the WS transport before falling through.
 */
const CODEX_WEBSOCKET_FIRST_EVENT_TIMEOUT_MS = Number($env.PI_CODEX_WEBSOCKET_FIRST_EVENT_TIMEOUT_MS || 300_000);
const CODEX_WEBSOCKET_RETRY_BUDGET = Number($env.PI_CODEX_WEBSOCKET_RETRY_BUDGET || CODEX_MAX_RETRIES);
const CODEX_WEBSOCKET_RETRY_DELAY_MS = Number($env.PI_CODEX_WEBSOCKET_RETRY_DELAY_MS || CODEX_RETRY_DELAY_MS);
const CODEX_WEBSOCKET_TRANSPORT_ERROR_PREFIX = "Codex websocket transport error";
// The native-lane steering rejection is replayable: the session stops steering
// first, so the replay cannot trip it again. `upstream_stream_truncated` is a
// gateway's in-band stand-in for a cut upstream stream — the same failure as an
// EOF before the terminal event, which already retries.
const CODEX_RETRYABLE_EVENT_CODES = new Set([
	"model_error",
	"server_error",
	"internal_error",
	"upstream_stream_truncated",
	AIError.CODEX_NATIVE_LANE_STEER_REJECTED_CODE,
]);
/**
 * Turn lanes (see `#steeringLaneKey`) that refused a steer, shared across sessions so each new
 * session queues follow-ups instead of losing a response to the same refusal. Entries expire so
 * server-side support is picked up once it ships.
 */
const unsupportedSteeringLanes = new LRUCache<string, true>({ max: 256, ttl: 4 * 60 * 60 * 1000 });
const CODEX_RETRYABLE_EVENT_MESSAGE =
	/processing your request|retry your request|temporar(?:y|ily)|overloaded|service.?unavailable|internal error|server error/i;

const X_CODEX_TURN_STATE_HEADER = "x-codex-turn-state";
const X_MODELS_ETAG_HEADER = "x-models-etag";
/** WebSocket frames cannot carry per-request HTTP headers; codex-rs mirrors the lite marker into `client_metadata` under this key. */
const CODEX_WS_RESPONSES_LITE_CLIENT_METADATA_KEY = "ws_request_header_x_openai_internal_codex_responses_lite";
/** `response.metadata` payload key carrying ChatGPT moderation metadata. */
const CODEX_MODERATION_METADATA_KEY = "openai_chatgpt_moderation_metadata";
/** Connection-level websocket failures that should immediately fall back to SSE without retrying. */
const CODEX_WEBSOCKET_FATAL_PATTERNS = ["websocket error:", "websocket closed before open", "connection timeout"];
/** Max total time to spend retrying 429s with server-provided delays (5 minutes). */
const CODEX_RATE_LIMIT_BUDGET_MS = 5 * 60 * 1000;
// Provider/model failure modes: Codex can keep a response alive by streaming
// tool-call input forever without progress — whitespace-only argument deltas,
// or one block of lines repeated back to back (a model stuck where its custom
// tool grammar masks every way to finish; see ToolInputLoopDetector). Those
// frames count as transport activity, so idle timers never fire; cap the run
// before raw debug buffers and partial input grow without semantic progress.
const CODEX_WHITESPACE_TOOL_CALL_ARGUMENT_DELTA_EVENT_LIMIT = 256;
const CODEX_WHITESPACE_TOOL_CALL_ARGUMENT_DELTA_CHAR_LIMIT = 16 * 1024;
const CODEX_DEGENERATE_TOOL_CALL_RETRY_LIMIT = 2;
const CODEX_DEGENERATE_TOOL_CALL_RETRY_DELAY_MS = 250;

export type CodexTransport = "sse" | "websocket";
type CodexEventItem =
	| ResponseReasoningItem
	| ResponseOutputMessage
	| ResponseFunctionToolCall
	| ResponseCustomToolCall
	| ResponseComputerToolCall
	| ResponseVideoMetadataCall
	| ResponseVideoReadCall
	| ResponseOutputItem.ImageGenerationCall;
type CodexOutputBlock =
	| ThinkingContent
	| TextContent
	| (ToolCall & { [kStreamingPartialJson]: string; [kStreamingLastParseLen]?: number });

interface CodexResponseUsage {
	input_tokens?: number;
	output_tokens?: number;
	total_tokens?: number;
	prompt_cache_hit_tokens?: number;
	input_tokens_details?: {
		cached_tokens?: number;
		cache_write_tokens?: number;
		cache_write_tokens_details?: ResponsesCacheWriteTtlDetails;
		orchestration_input_tokens?: number;
		orchestration_input_cached_tokens?: number;
	};
	cache_write_tokens_details?: ResponsesCacheWriteTtlDetails;
	output_tokens_details?: {
		reasoning_tokens?: number;
		orchestration_output_tokens?: number;
	};
}

/** Shape of the Codex request sent on the latest provider turn. */
export interface OpenAICodexTurnRequestDiagnostics {
	transport: "sse" | "websocket";
	previousResponseIdPresent: boolean;
	inputItemCount: number;
	inputItemTypes: string[];
	firstInputItemType?: string;
	inputJsonBytes: number;
	promptCacheKey?: string;
	toolsHash?: string;
	optionsHash: string;
	canAppendBeforeRequest: boolean;
}

/** Raw provider usage plus the normalized buckets OMP displays for the latest Codex turn. */
export interface OpenAICodexTurnUsageDiagnostics {
	rawInputTokens: number;
	rawCachedTokens: number;
	rawUncachedTokens: number;
	rawOutputTokens: number;
	rawTotalTokens?: number;
	rawOrchestrationInputTokens?: number;
	rawOrchestrationCachedTokens?: number;
	rawOrchestrationOutputTokens?: number;
	displayedInputTokens: number;
	displayedOutputTokens: number;
	displayedCacheReadTokens: number;
	displayedCacheWriteTokens: number;
	displayedTotalTokens: number;
	displayedOrchestrationInputTokens: number;
	displayedOrchestrationCacheReadTokens: number;
	displayedOrchestrationOutputTokens: number;
}

/** Latest Codex turn request/usage diagnostics exposed to debug UIs and tests. */
export interface OpenAICodexTurnDiagnostics {
	request: OpenAICodexTurnRequestDiagnostics;
	usage?: OpenAICodexTurnUsageDiagnostics;
}

/**
 * Per-session request-shape counters and latest turn diagnostics. Despite the
 * name, these cover both transports.
 */
export interface OpenAICodexWebSocketDebugStats {
	fullContextRequests: number;
	deltaRequests: number;
	lastInputItems: number;
	lastDeltaInputItems?: number;
	lastPreviousResponseId?: string;
	lastTurn?: OpenAICodexTurnDiagnostics;
}

/**
 * Per-session transport state shared by both transports: WebSocket turn
 * chaining, models-etag headers, connection pooling, and debug stats. The name
 * is historical — SSE-only sessions use it too.
 */
export type CodexWebSocketSessionState = {
	sessionId: string;
	disableWebsocket: boolean;
	lastRequest?: RequestBody;
	/** Last completed response; an in-progress response cannot replace the retry baseline. */
	lastResponseId?: string;
	lastResponseItems?: InputItem[];
	canAppend: boolean;
	modelsEtag?: string;
	connection?: CodexWebSocketConnection;
	/**
	 * Steering the server accepted on `connection` for `lastResponseId`. The
	 * next request reads the server's automatic successor or sends only the
	 * pending tool output; see {@link planSteeredRequest}.
	 */
	acceptedSteering?: { connection: CodexWebSocketConnection; steers: CodexAcceptedSteer[] };
	/** The server refused steering for this session (native turn lane); later responses are not steered. */
	steeringUnsupported?: boolean;
	lastTransport?: CodexTransport;
	fallbackCount: number;
	lastFallbackAt?: number;
	prewarmed: boolean;
	prewarm?: Promise<void>;
	stats: OpenAICodexWebSocketDebugStats;
};

interface CodexTurnStateCell {
	value?: string;
}

export interface CodexLivePrefix {
	readonly sessionId: string;
	readonly root: Readonly<Record<string, unknown>>;
	readonly responsesLite: boolean;
}

export interface CodexProviderSessionState extends ProviderSessionState {
	webSocketSessions: Map<string, CodexWebSocketSessionState>;
	webSocketPublicToPrivate: Map<string, string>;
	metadataSessions: Map<string, CodexMetadataSessionState>;
	/** `configuration_update` effort baselines, keyed by model + session. */
	effortControls: Map<string, OpenAIEffortControlState<ReasoningConfig["effort"]>>;
	/** Frozen cache-defining root + encoding recorded by the last live main turn per `(baseUrl, model, session)`. */
	livePrefixes: Map<string, CodexLivePrefix>;
}

/** Request classification encoded in Codex turn metadata. */
export type OpenAICodexRequestKind = "turn" | "prewarm" | "compaction";

interface CodexCompatibilityIdentity {
	installationId: string;
	sessionId: string;
	/**
	 * Session the backend derives prompt-cache affinity from, sent in every
	 * session header: the inherited route for a fork or side request
	 * (`resolveCacheAffinitySessionId`), else `sessionId`. Turn metadata keeps `sessionId`.
	 */
	affinitySessionId?: string;
	threadId: string;
	windowId: string;
	parentThreadId?: string;
	subagent?: string;
	internal?: boolean;
	betaFeatures?: string;
	retainUsageAttribution?: boolean;
	turnMetadataJson?: string;
}

interface CodexRequestMetadata extends CodexCompatibilityIdentity {
	turnId: string;
	turnMetadataJson: string;
	clientMetadata: Record<string, string>;
}

function getOrCreateCodexTurnState(
	session: CodexMetadataSessionState,
	compatibilityKey: string | undefined,
): CodexTurnStateCell {
	if (!compatibilityKey) return {};
	const existing = session.turnStates.get(compatibilityKey);
	if (existing) return existing;
	const created: CodexTurnStateCell = {};
	session.turnStates.set(compatibilityKey, created);
	return created;
}

/**
 * Drop every compatibility-scoped sticky-routing token when a fresh logical
 * turn begins, mirroring codex-rs's per-turn `OnceLock`. Standalone compaction
 * owns a throwaway cell, so it never disturbs the live turn's tokens. Runs on
 * every entry path that opens a turn — the normal stream (`createCodexRequestContext`)
 * and the raw compaction routes (`createOpenAICodexCompatibilityMetadata`).
 */
function clearCodexTurnStatesForNewTurn(
	session: CodexMetadataSessionState,
	startNewTurn: boolean,
	compaction: CodexCompactionRequestContext | undefined,
): void {
	if (startNewTurn && compaction?.phase !== "standalone_turn") session.turnStates.clear();
}

function createCodexCompatibilityIdentity(session: CodexMetadataSessionState): CodexCompatibilityIdentity {
	return {
		installationId: getInstallId(),
		sessionId: session.sessionId,
		threadId: session.threadId,
		windowId: `${session.threadId}:${session.windowNumber}`,
	};
}

function resolveCodexStartNewTurn(
	session: CodexMetadataSessionState,
	requestKind: OpenAICodexRequestKind,
	compaction: CodexCompactionRequestContext | undefined,
	override: boolean | undefined,
): boolean {
	if (requestKind !== "compaction") {
		if (requestKind === "turn") {
			const reuseCompactionTurn = session.reuseTurnForNextRequest === true;
			session.reuseTurnForNextRequest = false;
			session.compactionOperationId = undefined;
			if (reuseCompactionTurn) return false;
		}
		return override ?? requestKind === "turn";
	}
	if (!compaction) return override ?? false;
	const startsNewOperation = session.compactionOperationId !== compaction.operationId;
	if (startsNewOperation) session.reuseTurnForNextRequest = false;
	session.compactionOperationId = compaction.operationId;
	return override ?? (compaction.phase !== "mid_turn" && startsNewOperation);
}

function createCodexRequestMetadata(
	session: CodexMetadataSessionState,
	requestKind: OpenAICodexRequestKind,
	options: {
		startNewTurn: boolean;
		upstreamId?: string;
		internal?: boolean;
		inputTurnId?: string;
		predecessorIds?: string[];
		attempt?: StreamOptions["codexSamplingAttempt"];
		model?: string;
		reasoningEffort?: ReasoningConfig["effort"];
		turnStartedAtUnixMs?: number;
		clientMetadata?: Readonly<Record<string, string>>;
		parentTurnId?: string;
		compaction?: CodexCompactionRequestContext;
		affinitySessionId?: string;
	},
): CodexRequestMetadata {
	// Startup prewarm uses codex-rs's empty INITIAL_SUBMIT_ID without advancing the active turn.
	const prewarm = requestKind === "prewarm";
	if (!prewarm && (options.startNewTurn || !session.turnId)) {
		session.turnId = options.inputTurnId ?? Bun.randomUUIDv7();
		session.turnStartedAtUnixMs = options.turnStartedAtUnixMs;
	}
	const turnId = prewarm ? "" : session.turnId!;
	const originator = codexOriginator();
	const identity = createCodexCompatibilityIdentity(session);
	if (options.upstreamId) {
		identity.sessionId = options.upstreamId;
		identity.threadId = options.upstreamId;
		identity.windowId = `${options.upstreamId}:${session.windowNumber}`;
	}
	// codex-rs `set_parent_turn_id` ignores blank values; keep the original
	// spelling when non-blank.
	const origin = session.origin;
	const parentTurnId = options.parentTurnId?.trim() ? options.parentTurnId : origin?.parentTurnId;
	const rootTurnId = origin?.rootTurnId ?? parentTurnId ?? turnId;
	const parentThreadId = origin?.parentThreadId;
	const subagent = origin?.subagentKind === "thread_spawn" ? "collab_spawn" : undefined;
	if (requestKind === "turn") session.rootTurnId = rootTurnId;
	const turnMetadata: Record<string, unknown> = {
		installation_id: identity.installationId,
		session_id: identity.sessionId,
		thread_id: identity.threadId,
		agent_name: origin?.agentName ?? "/root",
		parent_thread_id: parentThreadId,
		forked_from_thread_id: parentThreadId ? undefined : origin?.forkedFromThreadId,
		subagent_kind: origin?.subagentKind,
		turn_id: turnId,
		window_id: identity.windowId,
		window_number: session.windowNumber,
		context_window_id: session.contextWindowId,
		request_kind: requestKind,
		history_initialization: origin?.historyInitialization ?? "new",
		thread_source: subagent ? "subagent" : originator === "codex_cli_rs" ? undefined : "user",
		reasoning_effort: options.reasoningEffort,
		// OMP, not a Codex sandbox or review service, owns tool execution. Never advertise read-only enforcement.
		sandbox: "none",
		sandbox_mode: "danger-full-access",
		auto_review_enabled: false,
		node_repl_auto_review_required: false,
		node_repl_disabled: false,
		analytics_enabled: false,
		model: options.model,
	};
	if (requestKind === "turn") {
		turnMetadata.root_turn_id = rootTurnId;
		if (!subagent && originator === "codex_exec") turnMetadata.turn_trigger = "exec";
	}
	if (parentTurnId) turnMetadata.parent_turn_id = parentTurnId;
	if (options.compaction) {
		turnMetadata.compaction = {
			trigger: options.compaction.trigger,
			reason: options.compaction.reason,
			implementation: options.compaction.implementation,
			phase: options.compaction.phase,
			strategy: options.compaction.strategy,
		};
	}
	if (!prewarm && session.turnStartedAtUnixMs !== undefined) {
		turnMetadata.turn_started_at_unix_ms = session.turnStartedAtUnixMs;
	}
	const extra = options.clientMetadata;
	if (extra) {
		for (const key in extra) {
			if (Object.hasOwn(extra, key) && !isReservedCodexMetadataKey(key)) turnMetadata[key] = extra[key];
		}
	}
	const workspaces = origin?.workspaces;
	const handshake = origin?.preConnectWorkspaces ?? workspaces;
	if (handshake && Object.keys(handshake).length) turnMetadata.workspaces = handshake;
	const turnMetadataJson = boundedCodexTurnMetadata(turnMetadata);
	const clientMetadata: Record<string, string> = {
		originator,
		[OPENAI_HEADERS.INSTALLATION_ID]: identity.installationId,
		session_id: identity.sessionId,
		thread_id: identity.threadId,
		[OPENAI_HEADERS.WINDOW_ID]: identity.windowId,
		turn_id: turnId,
	};
	if (requestKind === "turn") clientMetadata.root_turn_id = rootTurnId;
	if (parentThreadId) clientMetadata[OPENAI_HEADERS.PARENT_THREAD_ID] = parentThreadId;
	if (subagent) clientMetadata[OPENAI_HEADERS.SUBAGENT] = subagent;
	// Both projections, mirroring codex-rs `CodexResponsesMetadata::to_client_metadata`:
	// the flat key above/below AND the field inside the turn-metadata JSON.
	if (parentTurnId) clientMetadata.parent_turn_id = parentTurnId;
	// Sampling lineage is body-only. A continuation on the same socket need not be in the same turn.
	const sampling = requestKind === "turn" && options.internal;
	if (sampling) {
		turnMetadata.sampling_request_id = options.attempt
			? (options.attempt.id ??= crypto.randomUUID())
			: crypto.randomUUID();
		turnMetadata.predecessor_response_ids = options.predecessorIds;
	}
	if (origin?.toolNamespacesInfo) turnMetadata.tool_namespaces_info = origin.toolNamespacesInfo;
	if (handshake !== workspaces)
		turnMetadata.workspaces = workspaces && Object.keys(workspaces).length ? workspaces : undefined;
	clientMetadata[OPENAI_HEADERS.TURN_METADATA] =
		sampling || origin?.toolNamespacesInfo || handshake !== workspaces
			? boundedCodexTurnMetadata(turnMetadata, origin?.preConnectWorkspaces)
			: turnMetadataJson;
	return {
		...identity,
		internal: options.internal,
		betaFeatures: codexBetaFeatures(origin?.experimentalFeatures),
		retainUsageAttribution: origin?.usageAttribution === "retain",
		parentThreadId,
		subagent,
		affinitySessionId: options.affinitySessionId,
		turnId,
		turnMetadataJson,
		clientMetadata,
	};
}

function applyCodexCompatibilityHeaders(headers: Headers, metadata: CodexCompatibilityIdentity): void {
	headers.set("x-codex-exclude", metadata.retainUsageAttribution ? "tools" : "tools,usage.attribution");
	if (metadata.betaFeatures) headers.set(OPENAI_HEADERS.CODEX_BETA_FEATURES, metadata.betaFeatures);
	headers.set(OPENAI_HEADERS.SESSION_ID, metadata.affinitySessionId ?? metadata.sessionId);
	headers.set(OPENAI_HEADERS.THREAD_ID, metadata.threadId);
	headers.set(OPENAI_HEADERS.WINDOW_ID, metadata.windowId);
	if (metadata.parentThreadId) headers.set(OPENAI_HEADERS.PARENT_THREAD_ID, metadata.parentThreadId);
	else headers.delete(OPENAI_HEADERS.PARENT_THREAD_ID);
	if (metadata.subagent) headers.set(OPENAI_HEADERS.SUBAGENT, metadata.subagent);
	else headers.delete(OPENAI_HEADERS.SUBAGENT);
	if (metadata.turnMetadataJson) {
		headers.set(OPENAI_HEADERS.TURN_METADATA, metadata.turnMetadataJson);
	} else {
		headers.delete(OPENAI_HEADERS.TURN_METADATA);
	}
}

/**
 * Synthesize Codex request identity for raw provider routes such as remote
 * compaction while reusing the live session's thread, window, and turn.
 */
export function createOpenAICodexCompatibilityMetadata(
	options: OpenAICodexCompatibilityMetadataOptions,
): OpenAICodexCompatibilityMetadata {
	if (options.clientMetadata) validateCodexExtraMetadata(options.clientMetadata);
	const providerState = getCodexProviderSessionState(options.providerSessionState);
	const sessionId = normalizeOpenAIPromptCacheKey(options.sessionId) ?? crypto.randomUUID();
	const session = getOrCreateCodexMetadataSessionState(sessionId, providerState);
	const startNewTurn = resolveCodexStartNewTurn(
		session,
		options.requestKind,
		options.compaction,
		options.startNewTurn,
	);
	clearCodexTurnStatesForNewTurn(session, startNewTurn, options.compaction);
	const metadata = createCodexRequestMetadata(session, options.requestKind, {
		startNewTurn,
		turnStartedAtUnixMs: options.turnStartedAtUnixMs ?? (startNewTurn || !session.turnId ? Date.now() : undefined),
		clientMetadata: options.clientMetadata,
		parentTurnId: options.parentTurnId,
		compaction: options.compaction,
		affinitySessionId: normalizeOpenAIPromptCacheKey(resolveCacheAffinitySessionId(options)),
	});
	const headers = new Headers();
	applyCodexCompatibilityHeaders(headers, metadata);
	if (options.includeInstallationHeader) {
		headers.set(OPENAI_HEADERS.INSTALLATION_ID, metadata.installationId);
	}
	return {
		clientMetadata: { ...metadata.clientMetadata },
		headers: Object.fromEntries(headers.entries()),
	};
}

interface CodexTransportCursor {
	readonly websocketState?: CodexWebSocketSessionState;
	readonly metadataSession: CodexMetadataSessionState;
	close(): void;
}

interface CodexRequestContext {
	apiKey: string;
	accountId?: string;
	baseUrl: string;
	url: string;
	requestHeaders: Record<string, string>;
	transportSessionId?: string;
	providerSessionState?: CodexProviderSessionState;
	closeCursor?: () => void;
	recordSentLivePrefix?: (body: Readonly<RequestBody>) => void;
	commitLivePrefix?: () => void;
	websocketState?: CodexWebSocketSessionState;
	turnState: CodexTurnStateCell;
	responsesLite: boolean;
	requestMetadata?: CodexRequestMetadata;
	mail?: CodexSamplingSource["mail"];
	matchedMail?: string[];
	partialOutput?: boolean;
	audioReplayBlocked?: boolean;
	effortRecord?: CodexEffortHistory["record"];
	transformedBody: RequestBody;
	rawRequestDump: RawHttpRequestDump;
}

interface CodexRequestSetup {
	requestSignal: AbortSignal;
	wrapCodexSseStream: (source: AsyncGenerator<Record<string, unknown>>) => AsyncGenerator<Record<string, unknown>>;
	requestAbortController: AbortController;
	firstEventTimeoutMs: number | undefined;
	websocketIdleTimeoutMs: number | undefined;
	websocketFirstEventTimeoutMs: number | undefined;
}

interface CodexOpenItem {
	item: CodexEventItem;
	block: CodexOutputBlock | null;
	/** Index of {@link block} in `output.content`; `-1` when no block was created for this item. */
	contentIndex: number;
	itemId?: string;
	outputIndex?: number;
	nativeOutputItem?: Record<string, unknown>;
}

class CodexStreamRuntime {
	eventStream: AsyncGenerator<Record<string, unknown>>;
	requestBodyForState: RequestBody;
	transport: CodexTransport;
	websocketState?: CodexWebSocketSessionState;
	/**
	 * Items open on the wire keyed by `item.id`. `response.output_item.added`
	 * registers here; `output_item.done` removes. A keyed event whose `item_id`
	 * is not present is dropped rather than appended to a sibling.
	 */
	openItems = new Map<string, CodexOpenItem>();
	/**
	 * Items open on the wire keyed by `output_index` for streams whose function
	 * call items omit `id`; these still carry `output_index` on deltas/done.
	 */
	openItemsByOutputIndex = new Map<number, CodexOpenItem>();
	/**
	 * Most recently added open item for events that omit both `item_id` and
	 * `output_index`. Always tracks the latest `output_item.added`, including
	 * fully keyless items that never make it into the keyed maps; cleared when
	 * its item closes.
	 */
	currentEntry: CodexOpenItem | null = null;
	/** Convenience mirrors of {@link currentEntry} for legacy singleton handlers. */
	currentItem: CodexEventItem | null = null;
	currentBlock: CodexOutputBlock | null = null;
	nativeOutputItems: Array<Record<string, unknown>> = [];
	nativeOutputEntries: CodexOpenItem[] = [];
	/** Sequential-cutoff summary sections/emitted text, global to the response (indices span reasoning items). */
	cutoffSummaries: SequentialCutoffSummaryState = createSequentialCutoffSummaryState();
	/** Summary deltas buffered while waiting to see whether atomic `.done` events arrive. */
	pendingSummaryDeltas = new Map<CodexOpenItem, string[]>();
	websocketStreamRetries = 0;
	providerRetryAttempt = 0;
	sawTerminalEvent = false;
	interrupted = false;
	canSafelyReplayWebsocketOverSse = true;
	toolInputGuard?: CodexToolInputGuard;
	degenerateToolCallRetries = 0;

	constructor(initial: {
		eventStream: AsyncGenerator<Record<string, unknown>>;
		requestBodyForState: RequestBody;
		transport: CodexTransport;
		websocketState?: CodexWebSocketSessionState;
	}) {
		this.eventStream = initial.eventStream;
		this.requestBodyForState = initial.requestBodyForState;
		this.transport = initial.transport;
		this.websocketState = initial.websocketState;
	}

	/**
	 * Wipe per-attempt accumulator state before a recovery path replays the turn.
	 * Keeps {@link openItems} and the legacy singleton-current pointers in lockstep
	 * with {@link nativeOutputItems} so a stale delta from the failed attempt can't
	 * bind to a sibling on the retry.
	 */
	resetAccumulators(): void {
		this.openItems.clear();
		this.openItemsByOutputIndex.clear();
		this.currentEntry = null;
		this.currentItem = null;
		this.currentBlock = null;
		this.nativeOutputItems.length = 0;
		this.nativeOutputEntries.length = 0;
		this.pendingSummaryDeltas.clear();
		this.cutoffSummaries = createSequentialCutoffSummaryState();
	}

	finalizeNativeOutputItems(): Array<Record<string, unknown>> {
		if (this.nativeOutputEntries.length === 0) return this.nativeOutputItems;
		const ordered: Array<Record<string, unknown>> = [];
		for (const entry of this.nativeOutputEntries) {
			if (entry.nativeOutputItem) ordered.push(entry.nativeOutputItem);
		}
		ordered.push(...this.nativeOutputItems);
		this.nativeOutputEntries.length = 0;
		this.nativeOutputItems = ordered;
		return ordered;
	}

	/**
	 * Look up the open item a Codex stream event targets. `item_id` wins because it
	 * uniquely identifies a response item; `output_index` covers idless function
	 * call items. A keyed event whose target is already closed is dropped instead
	 * of being routed to a sibling. Only streams that omit both keys fall back to
	 * {@link currentEntry} — the most recently added item, including fully keyless
	 * ones that never reached the keyed maps.
	 */
	openItemForEvent(rawEvent: Record<string, unknown>): CodexOpenItem | null {
		const itemId = typeof rawEvent.item_id === "string" ? rawEvent.item_id : "";
		if (itemId) return this.openItems.get(itemId) ?? null;
		const outputIndex =
			typeof rawEvent.output_index === "number" && Number.isFinite(rawEvent.output_index)
				? Math.trunc(rawEvent.output_index)
				: undefined;
		if (outputIndex !== undefined) return this.openItemsByOutputIndex.get(outputIndex) ?? null;
		return this.currentEntry;
	}
	queueSummaryDelta(entry: CodexOpenItem | null | undefined, delta: string): void {
		if (entry?.block?.type !== "thinking" || delta.length === 0) return;
		const pending = this.pendingSummaryDeltas.get(entry) ?? [];
		pending.push(delta);
		this.pendingSummaryDeltas.set(entry, pending);
	}

	takeSummaryDeltas(entry: CodexOpenItem | null | undefined): string[] {
		if (!entry) return [];
		const pending = this.pendingSummaryDeltas.get(entry) ?? [];
		this.pendingSummaryDeltas.delete(entry);
		return pending;
	}

	closeOpenItem(entry: CodexOpenItem | null | undefined): void {
		if (!entry) return;
		if (entry.itemId) this.openItems.delete(entry.itemId);
		if (entry.outputIndex !== undefined) this.openItemsByOutputIndex.delete(entry.outputIndex);
		if (this.currentEntry === entry) {
			this.currentEntry = null;
			this.currentItem = null;
			this.currentBlock = null;
		}
	}

	/**
	 * Watch one tool-input delta for the shapes that keep a call streaming without
	 * progress: a run of whitespace-only deltas, or a block of lines repeated back to
	 * back ({@link ToolInputLoopDetector}). Returns the interruption once either
	 * passes its limit.
	 */
	observeToolInputDelta(
		rawEvent: Record<string, unknown>,
		itemType: "function_call" | "custom_tool_call",
		delta: string,
	): CodexDegenerateToolCallInterruption | undefined {
		const itemId =
			typeof rawEvent.item_id === "string" && rawEvent.item_id.length > 0
				? rawEvent.item_id
				: (this.currentItem?.id ?? "");
		const outputIndex =
			typeof rawEvent.output_index === "number" && Number.isFinite(rawEvent.output_index)
				? Math.trunc(rawEvent.output_index)
				: undefined;
		const sequenceNumber =
			typeof rawEvent.sequence_number === "number" && Number.isFinite(rawEvent.sequence_number)
				? Math.trunc(rawEvent.sequence_number)
				: undefined;
		let guard = this.toolInputGuard;
		if (!guard || guard.itemId !== itemId || guard.outputIndex !== outputIndex) {
			guard = {
				itemId,
				outputIndex,
				whitespaceEvents: 0,
				whitespaceChars: 0,
				// Raw custom-tool input breaks lines on LF; function-call JSON escapes them.
				lines: new ToolInputLoopDetector(itemType === "custom_tool_call" ? "\n" : "\\n"),
			};
			this.toolInputGuard = guard;
		}

		const itemLabel = itemId ? ` for item ${itemId}` : "";
		const loop = guard.lines.push(delta);
		if (loop) {
			return {
				message: `Interrupted OpenAI Codex response after its tool-call input repeated a ${loop.period}-line block ${loop.repeats} times back to back (${loop.lines} lines)${itemLabel}.`,
			};
		}
		if (!isJsonWhitespaceOnly(delta)) {
			guard.whitespaceEvents = 0;
			guard.whitespaceChars = 0;
			return undefined;
		}

		if (guard.whitespaceEvents === 0) guard.firstSequenceNumber = sequenceNumber;
		guard.whitespaceEvents += 1;
		guard.whitespaceChars += delta.length;
		guard.lastSequenceNumber = sequenceNumber;
		if (
			guard.whitespaceEvents < CODEX_WHITESPACE_TOOL_CALL_ARGUMENT_DELTA_EVENT_LIMIT &&
			guard.whitespaceChars < CODEX_WHITESPACE_TOOL_CALL_ARGUMENT_DELTA_CHAR_LIMIT
		) {
			return undefined;
		}

		const sequenceLabel =
			guard.firstSequenceNumber === undefined || guard.lastSequenceNumber === undefined
				? ""
				: `, sequence ${guard.firstSequenceNumber}..${guard.lastSequenceNumber}`;
		return {
			message: `Interrupted OpenAI Codex response after ${guard.whitespaceEvents} consecutive whitespace-only tool-call argument delta events (${guard.whitespaceChars} chars${sequenceLabel})${itemLabel}.`,
		};
	}

	/** A function-call arguments or custom-tool input delta: fed to the degenerate-input breaker, then streamed into its open call. */
	handleToolInputDelta(
		rawEvent: Record<string, unknown>,
		itemType: "function_call" | "custom_tool_call",
		stream: AssistantMessageEventStream,
		output: AssistantMessage,
		tools: readonly Tool[] | undefined,
	): CodexDegenerateToolCallInterruption | undefined {
		const delta = typeof rawEvent.delta === "string" ? rawEvent.delta : "";
		// Observe BEFORE the item/block guard: degenerate frames can keep
		// arriving after the item closed (entry detached) and still count as
		// progress for the idle watchdogs — dropping them unobserved would reopen
		// the infinite-loop hole the breaker exists for.
		const interruption = this.observeToolInputDelta(rawEvent, itemType, delta);
		if (interruption) return interruption;
		// Route to the entry the event keys to; a delta whose item already closed
		// is dropped instead of leaking into a sibling tool call (#2619).
		const entry = this.openItemForEvent(rawEvent);
		if (!entry) return undefined;
		if (entry.item.type !== itemType || entry.block?.type !== "toolCall") return undefined;
		if (itemType === "function_call") {
			accumulateToolCallArgumentsDelta(entry.block, delta, stream, output, entry.contentIndex);
		} else {
			accumulateCustomToolCallInputDelta(entry.block, delta, stream, output, entry.contentIndex, tools);
		}
		return undefined;
	}

	handleToolCallArgumentsDone(rawEvent: Record<string, unknown>): void {
		const entry = this.openItemForEvent(rawEvent);
		if (entry?.item.type !== "function_call" || entry.block?.type !== "toolCall") return;
		const args = rawEvent.arguments;
		if (typeof args === "string") finalizeToolCallArgumentsDone(entry.block, args);
	}

	handleCustomToolCallInputDone(rawEvent: Record<string, unknown>, tools: readonly Tool[] | undefined): void {
		const entry = this.openItemForEvent(rawEvent);
		if (entry?.item.type !== "custom_tool_call" || entry.block?.type !== "toolCall") return;
		const input = rawEvent.input;
		if (typeof input === "string") finalizeCustomToolCallInputDone(entry.block, input, tools);
	}
}

/** Degenerate-input tracking for the tool call currently streaming; see `observeToolInputDelta`. */
interface CodexToolInputGuard {
	itemId: string;
	outputIndex?: number;
	/** The current run of whitespace-only deltas. */
	whitespaceEvents: number;
	whitespaceChars: number;
	firstSequenceNumber?: number;
	lastSequenceNumber?: number;
	lines: ToolInputLoopDetector;
}

interface CodexDegenerateToolCallInterruption {
	message: string;
}

interface CodexStreamFailureContext {
	model: Model<"codex-compatible-responses">;
	output: AssistantMessage;
	options: OpenAICodexResponsesOptions | undefined;
	requestContext: CodexRequestContext;
	runtime?: CodexStreamRuntime;
	startTime: number;
	firstTokenTime?: number;
}

interface CodexStreamCompletion {
	firstTokenTime?: number;
}

function isCodexWebSocketRetryableStreamError(error: unknown): boolean {
	if (!(error instanceof CodexWebSocketTransportError)) return false;
	const message = error.message.toLowerCase();
	return (
		message.includes("websocket closed (") ||
		message.includes("websocket closed before response completion") ||
		message.includes("websocket connection is unavailable") ||
		message.includes("websocket send failed") ||
		message.includes("websocket ping failed") ||
		message.includes("websocket pong timeout") ||
		message.includes("websocket message queue exceeded") ||
		message.includes("websocket request already in progress") ||
		message.includes("idle timeout waiting for websocket") ||
		message.includes("timeout waiting for first websocket event") ||
		message.includes("syntaxerror") ||
		message.includes("json")
	);
}

/**
 * Whether a stream event mirrors per-response HTTP headers (`x-codex-turn-state`,
 * `x-models-etag`) in its `headers` field. WebSocket frames carry no HTTP
 * headers; the live backend sends them on `codex.response.metadata`, while
 * `response.metadata` is the shape codex-rs parses.
 */
function isCodexHeaderMetadataEvent(type: unknown): boolean {
	return type === "codex.response.metadata" || type === "response.metadata";
}

function updateCodexSessionMetadataFromHeaders(
	turnState: CodexTurnStateCell | undefined,
	state: CodexWebSocketSessionState | undefined,
	headers: Headers | Record<string, string> | null | undefined,
): void {
	if ((!turnState && !state) || !headers) return;
	const resolvedHeaders = headers instanceof Headers ? headers : new Headers(headers);
	const responseTurnState = resolvedHeaders.get(X_CODEX_TURN_STATE_HEADER);
	if (turnState && turnState.value === undefined && responseTurnState && responseTurnState.length > 0) {
		turnState.value = responseTurnState;
	}
	const modelsEtag = resolvedHeaders.get(X_MODELS_ETAG_HEADER);
	if (state && modelsEtag && modelsEtag.length > 0) {
		state.modelsEtag = modelsEtag;
	}
}

function unrollCodexComputerItems(items: ResponseInput, supportsImageDetailOriginal: boolean): ResponseInput {
	const replayItems = stripOpenAIResponsesComputerLinkedReasoningIdsForReplay(items);
	const unrolled: ResponseInput = [];
	for (const item of replayItems) {
		if (item.type === "computer_call") {
			const actions = item.actions ?? (item.action ? [item.action] : []);
			unrolled.push({
				type: "function_call",
				call_id: item.call_id,
				name: "computer",
				arguments: JSON.stringify({ actions }),
				status: item.status,
			});
			continue;
		}
		if (item.type === "computer_call_output") {
			const image =
				typeof item.output.image_url === "string" && item.output.image_url.length > 0
					? ({
							type: "input_image",
							detail: supportsImageDetailOriginal ? "original" : "auto",
							image_url: item.output.image_url,
						} satisfies ResponseInputContent)
					: typeof item.output.file_id === "string" && item.output.file_id.length > 0
						? ({
								type: "input_image",
								detail: supportsImageDetailOriginal ? "original" : "auto",
								file_id: item.output.file_id,
							} satisfies ResponseInputContent)
						: undefined;
			unrolled.push({
				type: "function_call_output",
				call_id: item.call_id,
				output: image ? "(see attached image)" : "",
			});
			if (image) {
				unrolled.push({
					role: "user",
					content: [{ type: "input_text", text: "Attached image from computer tool result:" }, image],
				});
			}
			continue;
		}
		unrolled.push(item);
	}
	return unrolled;
}

function unrollCodexComputerAssistantMessage(message: AssistantMessage): AssistantMessage {
	let changed = false;
	const content = message.content.map(block => {
		if (block.type !== "toolCall" || block.providerMetadata?.type !== "computer") return block;
		changed = true;
		const call: ToolCall = {
			...block,
			arguments: { actions: structuredCloneJSON(block.providerMetadata.actions) },
		};
		delete call.providerMetadata;
		return call;
	});
	return changed ? { ...message, content } : message;
}

function unrollCodexComputerToolResult(message: ToolResultMessage): ToolResultMessage {
	if (message.providerMetadata?.type !== "computer") return message;
	const result: ToolResultMessage = { ...message };
	delete result.providerMetadata;
	return result;
}

function getCodexServiceTierCostMultiplier(
	model: Pick<Model<"codex-compatible-responses">, "serviceTierCost">,
	serviceTier: ServiceTier | "default" | undefined,
): number {
	// The subscription route draws on included plan usage, so its cost is the
	// usage-equivalent: each tier's multiplier comes from the catalog table, which
	// uses OpenAI's included-usage rates (GPT-6 Astra: Fast 2.5x, Ultrafast 8x;
	// GPT-6.2: Fast 2x, Ultrafast 6x). A tier with no entry stays at 1x rather
	// than an invented multiplier.
	if (serviceTier !== "flex" && serviceTier !== "priority" && serviceTier !== "ultrafast") return 1;
	return model.serviceTierCost?.[serviceTier] ?? 1;
}

/**
 * The tier a Codex turn was served at. The Codex backend echoes
 * `service_tier: "default"` on turns it serves at the sent tier (a `priority`
 * turn decodes at Fast speed yet reports `default`), so a `default` or `auto`
 * echo carries no information and, like an absent one, resolves to the sent
 * tier, or `default` when none was sent. Any other echo (`flex`, `priority`,
 * `ultrafast`, `scale`) is authoritative. The tier's identity is preserved even
 * when it has no pricing entry (`scale`), because the recorded tier also drives
 * premium-request and speed accounting. The echo cannot reveal a genuine
 * downgrade, so a downgraded turn is recorded at the sent tier.
 */
function resolveCodexCostServiceTier(res: ServiceTier | undefined, req?: unknown): ServiceTier {
	if (res !== undefined && res !== "default" && res !== "auto") return res;
	return parseServiceTier(req) ?? "default";
}

function applyCodexServiceTierPricing(
	model: Pick<Model<"codex-compatible-responses">, "provider" | "api" | "identity" | "serviceTierCost">,
	usage: AssistantMessage["usage"],
	resTier: ServiceTier | undefined,
	reqTier: unknown,
): ServiceTier {
	const resolvedTier = resolveCodexCostServiceTier(resTier, reqTier) ?? "default";
	usage.premiumRequests ??= getPremiumServiceTierRequests(resolvedTier, model, { served: true });
	const multiplier = getCodexServiceTierCostMultiplier(model, resolvedTier);
	if (multiplier === 1) return resolvedTier;
	scaleUsageCost(usage, multiplier);
	return resolvedTier;
}

/**
 * Drop a tier the request's own account does not offer. The body was built
 * against {@link Model.serviceTiers}, the union across accounts, and the
 * backend refuses a plan-gated tier (Ultrafast) from an account without it.
 */
function dropUnofferedServiceTier(
	body: Pick<RequestBody, "service_tier">,
	model: Model<"codex-compatible-responses">,
	accountId: string | undefined,
): void {
	if (!body.service_tier || !accountId) return;
	if (serviceTierOffersByAccount(model, body.service_tier)?.[accountId] === false) delete body.service_tier;
}

function resetOutputState(output: AssistantMessage): void {
	output.content.length = 0;
	output.usage = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	output.stopReason = "stop";
	output.stopDetails = undefined;
	delete output.responseId;
}

function createRequestSetup(options: OpenAICodexResponsesOptions | undefined): CodexRequestSetup {
	const requestAbortController = new AbortController();
	const requestSignal = options?.signal
		? AbortSignal.any([options.signal, requestAbortController.signal])
		: requestAbortController.signal;
	const idleTimeoutMs = options?.streamIdleTimeoutMs ?? getOpenAIStreamIdleTimeoutMs();
	const websocketIdleTimeoutMs = options?.streamIdleTimeoutMs ?? CODEX_WEBSOCKET_IDLE_TIMEOUT_MS;
	const firstEventTimeoutMs = options?.streamFirstEventTimeoutMs ?? getOpenAIStreamFirstEventTimeoutMs(idleTimeoutMs);
	const websocketFirstEventTimeoutMs = options?.streamFirstEventTimeoutMs ?? CODEX_WEBSOCKET_FIRST_EVENT_TIMEOUT_MS;
	const wrapCodexSseStream = (
		source: AsyncGenerator<Record<string, unknown>>,
	): AsyncGenerator<Record<string, unknown>> =>
		iterateWithIdleTimeout(source, {
			idleTimeoutMs,
			firstItemTimeoutMs: firstEventTimeoutMs,
			firstItemErrorMessage: "OpenAI Codex SSE stream timed out while waiting for the first event",
			errorMessage: "OpenAI Codex SSE stream stalled while waiting for the next event",
			onIdle: () => requestAbortController.abort(),
			onFirstItemTimeout: () => requestAbortController.abort(),
			abortSignal: options?.signal,
			isProgressItem: isResponsesWebSocketProgressEvent,
		});
	return {
		requestAbortController,
		requestSignal,
		wrapCodexSseStream,
		firstEventTimeoutMs,
		websocketIdleTimeoutMs,
		websocketFirstEventTimeoutMs,
	};
}

function acquireCodexTransportCursor(args: {
	role: OpenAICursorRole;
	shareLiveMetadata: boolean;
	providerSessionState?: CodexProviderSessionState;
	metadataSessionId: string;
	transportSessionId?: string;
	sessionKey?: string;
	publicSessionKey?: string;
}): CodexTransportCursor {
	const {
		role,
		shareLiveMetadata,
		providerSessionState,
		metadataSessionId,
		transportSessionId,
		sessionKey,
		publicSessionKey,
	} = args;
	const sharedMetadataSession = getOrCreateCodexMetadataSessionState(metadataSessionId, providerSessionState);
	if (role === "fork") {
		const forkState = createCodexProviderSessionState();
		if (sessionKey && publicSessionKey) {
			forkState.webSocketPublicToPrivate.set(publicSessionKey, sessionKey);
		}
		const sharedWebsocketState =
			sessionKey && transportSessionId && providerSessionState
				? providerSessionState.webSocketSessions.get(sessionKey)
				: undefined;
		const websocketState =
			sessionKey && transportSessionId
				? getCodexWebSocketSessionState(sessionKey, transportSessionId, forkState)
				: undefined;
		if (websocketState && sharedWebsocketState) {
			websocketState.disableWebsocket = sharedWebsocketState.disableWebsocket;
			websocketState.modelsEtag = sharedWebsocketState.modelsEtag;
		}
		const metadataSession: CodexMetadataSessionState = shareLiveMetadata
			? sharedMetadataSession
			: {
					sessionId: sharedMetadataSession.sessionId,
					threadId: sharedMetadataSession.threadId,
					origin: sharedMetadataSession.origin,
					windowNumber: sharedMetadataSession.windowNumber,
					contextWindowId: sharedMetadataSession.contextWindowId,
					turnStates: new Map(),
				};
		return {
			websocketState,
			metadataSession,
			close: () => forkState.close(),
		};
	}

	if (sessionKey && publicSessionKey) {
		providerSessionState?.webSocketPublicToPrivate.set(publicSessionKey, sessionKey);
	}
	const websocketState =
		sessionKey && transportSessionId && providerSessionState
			? getCodexWebSocketSessionState(sessionKey, transportSessionId, providerSessionState)
			: undefined;
	return {
		websocketState,
		metadataSession: sharedMetadataSession,
		close: () => {},
	};
}

/** A host-supplied country is only for Codex account requests, never inferred from locale or residency. */
function applyCodexCountry(body: RequestBody, model: Model, accountId: string | undefined, country: unknown): void {
	if (country === undefined || !accountId || !usesCodexOpenAIProvider(model) || !isOfficialCodexApiUrl(model.baseUrl))
		return;
	if (typeof country !== "string" || !/^[A-Za-z]{2}$/.test(country.trim())) {
		throw new AIError.ConfigurationError("requestCountry must contain exactly two ASCII letters");
	}
	const normalized = country.trim().toUpperCase();
	body.request_country = normalized === "XX" ? null : normalized;
}

function createCodexRequestContext(
	model: Model<"codex-compatible-responses">,
	constructedBody: Readonly<RequestBody>,
	options: OpenAICodexResponsesOptions | undefined,
	contextOptions: {
		cursorRole: OpenAICursorRole;
		responsesLite: boolean;
		startNewTurn?: boolean;
		turnStartedAtUnixMs?: number;
		threadId?: string;
		lease?: CodexRequestLease;
		sampling?: CodexSamplingSource;
		effort?: CodexEffortHistory;
	},
): CodexRequestContext {
	const apiKey = options?.apiKey || getEnvApiKey(model.provider) || "";
	if (!apiKey) {
		throw new AIError.MissingApiKeyError(model.provider);
	}

	// Copy before applying transport-scoped account/cursor stamps so the caller's
	// constructed prefix body remains unmutated.
	if (options?.codexCompaction && constructedBody.client_metadata)
		validateCodexExtraMetadata(constructedBody.client_metadata);
	const transformedBody: RequestBody = { ...constructedBody };
	const accountId = codexBackendAccount(model, apiKey, options?.oauthIdentity?.accountId);
	applyCodexAccessPrograms(transformedBody, model, accountId, options?.codexAccessPrograms);
	applyCodexCountry(transformedBody, model, accountId, options?.providerOptions?.requestCountry);
	dropUnofferedServiceTier(transformedBody, model, accountId);
	const baseUrl = model.baseUrl || CODEX_COMPATIBLE_BASE_URL;
	const url = resolveCodexResponsesUrl(baseUrl);
	applyCodexGatewayBody(transformedBody, model, url);

	const transportSessionId = normalizeOpenAIPromptCacheKey(options?.sessionId);
	const lease = contextOptions.lease;
	const upstreamId = lease && lease.upstreamId !== lease.owner ? lease.upstreamId : undefined;
	if (upstreamId && transformedBody.prompt_cache_key === lease?.owner) transformedBody.prompt_cache_key = upstreamId;
	const requestHeaders = mergeHeaders(model.headers, options?.headers);
	const rawRequestDump: RawHttpRequestDump = {
		provider: model.provider,
		api: model.api,
		model: model.id,
		method: "POST",
		url,
		body: transformedBody,
	};

	const providerSessionState = getCodexProviderSessionState(options?.providerSessionState);
	const responsesLite = contextOptions.responsesLite;
	const sessionKey = getCodexWebSocketSessionKey(
		upstreamId ?? transportSessionId,
		model,
		accountId,
		apiKey,
		baseUrl,
		responsesLite,
	);
	const publicSessionKey = transportSessionId ? `${baseUrl}:${model.id}:${transportSessionId}` : undefined;
	if (upstreamId && publicSessionKey && providerSessionState && contextOptions.cursorRole === "main") {
		const previous = providerSessionState.webSocketPublicToPrivate.get(publicSessionKey);
		if (previous && previous !== sessionKey && transportSessionId) {
			providerSessionState.webSocketSessions.get(previous)?.connection?.close("session_disposed");
			providerSessionState.webSocketSessions.delete(previous);
			providerSessionState.metadataSessions.get(transportSessionId)?.turnStates.delete(previous);
			providerSessionState.livePrefixes.delete(publicSessionKey);
		}
	}
	const recordsLiveRoot = options?.cursorRole === "main" && !options?.codexCompaction;
	let pendingLivePrefix: CodexLivePrefix | undefined;
	const captureLivePrefix = (body: Readonly<RequestBody>): void => {
		pendingLivePrefix = undefined;
		if (!recordsLiveRoot || !publicSessionKey || !transportSessionId || !providerSessionState) return;
		const choice = body.tool_choice;
		if (choice !== undefined && choice !== "auto") return;
		const root = extractOpenAIWireCacheRoot(body as unknown as Record<string, unknown>);
		delete root.access_programs;
		pendingLivePrefix = {
			sessionId: transportSessionId,
			root: Object.freeze(root),
			responsesLite,
		};
	};
	captureLivePrefix(constructedBody);
	const recordSentLivePrefix =
		recordsLiveRoot && publicSessionKey && transportSessionId && providerSessionState ? captureLivePrefix : undefined;
	const commitLivePrefix =
		recordsLiveRoot && publicSessionKey && transportSessionId && providerSessionState
			? () => {
					if (pendingLivePrefix) {
						providerSessionState.livePrefixes.set(publicSessionKey, pendingLivePrefix);
					}
				}
			: undefined;
	const compaction = options?.codexCompaction;
	const standaloneCompaction = compaction?.phase === "standalone_turn";
	const metadataSessionId = transportSessionId ?? contextOptions.threadId ?? crypto.randomUUID();
	// An explicit WS request without a host pool owns its socket until the response ends.
	const oneShot =
		(!sessionKey || !providerSessionState) &&
		codexGatewayWebSocketPreference(model, options?.preferWebsockets) === true;
	const cursor = acquireCodexTransportCursor({
		role: oneShot ? "fork" : contextOptions.cursorRole,
		shareLiveMetadata: compaction !== undefined && !standaloneCompaction,
		providerSessionState: oneShot ? undefined : providerSessionState,
		metadataSessionId,
		transportSessionId: oneShot ? metadataSessionId : transportSessionId,
		sessionKey: oneShot ? metadataSessionId : sessionKey,
		publicSessionKey,
	});
	const { websocketState, metadataSession, close: closeCursor } = cursor;
	const requestKind: OpenAICodexRequestKind = compaction ? "compaction" : "turn";
	const { sampling } = contextOptions;
	const projection = sampling?.mail?.project(transformedBody.input);
	const attempt = sampling && options?.codexSamplingAttempt;
	const startNewTurn = resolveCodexStartNewTurn(
		metadataSession,
		requestKind,
		compaction,
		attempt?.turnId ? false : (sampling?.startNewTurn ?? contextOptions.startNewTurn),
	);
	clearCodexTurnStatesForNewTurn(metadataSession, startNewTurn, compaction);
	// Standalone compaction owns a throwaway turn. Every live cell is isolated by
	// the same credential/backend/model/Lite key as its transport session.
	const turnState = standaloneCompaction ? {} : getOrCreateCodexTurnState(metadataSession, sessionKey);
	const requestMetadata = createCodexRequestMetadata(metadataSession, requestKind, {
		startNewTurn,
		upstreamId,
		inputTurnId: attempt?.turnId ?? sampling?.inputTurnId,
		attempt,
		internal: usesCodexOpenAIProvider(model),
		predecessorIds: attempt?.partial ? undefined : projection ? projection.predecessorIds : sampling?.predecessorIds,
		model: transformedBody.model,
		reasoningEffort: contextOptions.effort?.selected ?? transformedBody.reasoning?.effort,
		turnStartedAtUnixMs: compaction
			? startNewTurn || !metadataSession.turnId
				? Date.now()
				: undefined
			: contextOptions.turnStartedAtUnixMs,
		clientMetadata: transformedBody.client_metadata,
		parentTurnId: options?.parentTurnId,
		compaction,
		affinitySessionId: upstreamId ?? normalizeOpenAIPromptCacheKey(resolveCacheAffinitySessionId(options)),
	});
	if (attempt) attempt.turnId = requestMetadata.turnId;
	transformedBody.client_metadata = requestMetadata.clientMetadata;
	return {
		apiKey,
		accountId,
		baseUrl,
		url,
		requestHeaders,
		transportSessionId,
		providerSessionState,
		closeCursor,
		recordSentLivePrefix,
		commitLivePrefix,
		websocketState,
		turnState,
		responsesLite,
		requestMetadata,
		mail: sampling?.mail,
		matchedMail: projection?.matchedMail,
		partialOutput: attempt?.partial,
		effortRecord: contextOptions.effort?.record,
		transformedBody,
		rawRequestDump,
	};
}

async function buildCodexRequestContext(
	model: Model<"codex-compatible-responses">,
	context: Context,
	options: OpenAICodexResponsesOptions | undefined,
	lease?: CodexRequestLease,
): Promise<CodexRequestContext> {
	const responsesLite = resolveCodexResponsesLite(options?.responsesLite, model);
	const resolvedOptions = options?.responsesLite === responsesLite ? options : { ...options, responsesLite };
	const compatible = createCodexInputContext(model, options);
	const sampling = options?.codexCompaction
		? undefined
		: codexSamplingSource(
				model,
				context,
				compatible.threadId,
				compatible.internal,
				!!options?.onPayload,
				options?.providerSessionState &&
					getOrCreateCodexMetadataSessionState(
						compatible.threadId,
						getCodexProviderSessionState(options.providerSessionState),
					),
			);
	const { body, effort } = await buildCodexRequestBody(
		model,
		context,
		resolvedOptions,
		getOpenAIPromptCacheKey(options),
		undefined,
		false,
		compatible,
		sampling?.mail,
	);
	if (sampling?.mail?.replayed && body.input) {
		for (const item of body.input) {
			if (item.type === "agent_message" && item.id && sampling.mail.replayed.has(item.id))
				sampling.mail.bind(item.id, item);
		}
	}
	const isSameSessionFork =
		options?.cursorRole === "fork" &&
		(options.parentSessionId === undefined || options.parentSessionId === options.sessionId);
	const resumed = effort?.resumeTurn(compatible.threadId);
	if (sampling && resumed) sampling.inputTurnId = resumed;
	if (model.maxMessages && options?.cursorRole !== "fork" && body.input && body.input.length > model.maxMessages) {
		throw new AIError.ConfigurationError(
			`Codex input has ${body.input.length} items after context maintenance (maxMessages: ${model.maxMessages}). Compact the session or raise the limit.`,
		);
	}
	const request = createCodexRequestContext(model, body, resolvedOptions, {
		cursorRole:
			options?.codexCompaction || isSameSessionFork || (lease && options?.cursorRole === "fork") ? "fork" : "main",
		lease,
		responsesLite,
		threadId: compatible.threadId,
		effort,
		sampling,
		turnStartedAtUnixMs: options?.codexCompaction ? undefined : getCodexTurnStartedAtUnixMs(context),
	});
	if (!options?.codexCompaction) compatible.turns?.finish(request.requestMetadata?.turnId);
	sampling?.mail?.snapshot();
	if (request.requestMetadata && effort?.journal) {
		try {
			await effort.commit(compatible.threadId, request.requestMetadata.turnId, model.provider);
		} catch (error) {
			request.closeCursor?.();
			throw error;
		}
	}
	return request;
}

/**
 * Codex reasoning controls for the caller's request. `forceReasoningOff` always
 * sends the `none` tier. `disableReasoning` follows the catalog disable mode:
 * `none` where the model accepts it, else the lowest supported effort —
 * omitting effort would let the backend apply its default tier instead.
 */
function codexReasoningControls(
	model: Model<"codex-compatible-responses">,
	options: OpenAICodexResponsesOptions | undefined,
): Pick<CodexRequestOptions, "reasoningEffort" | "reasoningOff"> {
	if (options?.forceReasoningOff) return { reasoningOff: true };
	if (!options?.disableReasoning) return { reasoningEffort: options?.reasoning ?? model.thinking?.defaultLevel };
	if (model.reasoning && model.compat.reasoningDisableMode === "none-effort") return { reasoningOff: true };
	return { reasoningEffort: minimumSupportedEffort(model) };
}

/** Serialize normal Codex turns and V2 compaction with the same cacheable prefix. */
export async function buildTransformedCodexRequestBody(
	model: Model<"codex-compatible-responses">,
	context: Context,
	options: OpenAICodexResponsesOptions | undefined,
	promptCacheKey = getOpenAIPromptCacheKey(options),
	inputPrefix?: InputItem[],
): Promise<RequestBody> {
	const { body } = await buildCodexRequestBody(model, context, options, promptCacheKey, inputPrefix);
	if (model.compat.extraBody) applyCodexGatewayBody(body, model, resolveCodexResponsesUrl(model.baseUrl));
	return body;
}

/**
 * Serialize the request. Normal turns and V2 compaction serialize the same transcript identically,
 * so their prefixes stay byte-equal.
 */
async function buildCodexRequestBody(
	model: Model<"codex-compatible-responses">,
	context: Context,
	options: OpenAICodexResponsesOptions | undefined,
	promptCacheKey: string | undefined,
	inputPrefix?: InputItem[],
	prewarm = false,
	compatible = createCodexInputContext(model, options),
	mail?: CodexSamplingSource["mail"],
): Promise<{ body: RequestBody; effort?: CodexEffortHistory }> {
	if (options?.clientMetadata) validateCodexExtraMetadata(options.clientMetadata);
	const updates =
		compatible.internal &&
		model.compat.supportsConfigurationUpdate &&
		model.reasoningMode !== "pro" &&
		(!options?.codexCompaction || options.forkEffortControls === true);
	const sessionId = normalizeOpenAIPromptCacheKey(options?.sessionId);
	const parentId = normalizeOpenAIPromptCacheKey(options?.parentSessionId);
	const fork =
		options?.forkEffortControls ||
		options?.cursorRole === "fork" ||
		!!options?.codexCompaction ||
		(parentId !== undefined && parentId !== sessionId);
	const snapshot = options?.forkEffortControls === true;
	const effort = updates
		? codexEffortHistory(
				model,
				context.messages,
				compatible.threadId,
				options?.providerSessionState,
				prewarm ? "detached" : snapshot ? "snapshot" : fork ? "detached" : "sample",
			)
		: undefined;
	const responsesLite = resolveCodexResponsesLite(options?.responsesLite, model);
	compatible.responsesLite = responsesLite;
	const input = convertMessages(model, context, compatible, effort, mail);
	const policy = codexRequestPolicy(model);
	const params: RequestBody = {
		model: model.requestModelId ?? model.id,
		input: inputPrefix?.length ? [...inputPrefix, ...input] : input,
		stream: true,
		tool_choice: "auto",
		parallel_tool_calls: options?.providerOptions?.parallelToolCalls !== false,
		prompt_cache_key: promptCacheKey,
	};
	if (context.outputSchema !== undefined) {
		if (!asRecord(context.outputSchema) || !isValidJsonSchema(context.outputSchema)) {
			throw new AIError.ConfigurationError("Invalid Codex output JSON Schema");
		}
		params.text = {
			format: {
				type: "json_schema",
				strict: context.outputSchemaStrict ?? true,
				schema: cloneJsonTree(context.outputSchema),
				name: "codex_output_schema",
			},
		};
	}
	if (options?.promptCache?.ttl && resolveCacheRetention(options.cacheRetention) !== "none") {
		params.prompt_cache_options = { ttl: options.promptCache.ttl };
	}

	// `maxTokens` is intentionally not forwarded: transformRequestBody strips
	// `max_output_tokens`/`max_completion_tokens` (the Codex backend rejects
	// caller-supplied output caps). Sampling controls (`temperature`, `top_p`,
	// `top_k`, `min_p`, `presence_penalty`, `repetition_penalty`,
	// `frequency_penalty`, `stop`) are likewise refused with
	// `{"detail":"Unsupported parameter: temperature"}` etc., so we drop
	// everything from `StreamOptions` rather than forwarding any of them.
	// (#3117 — codex-rs sends none of these either.)
	applyOpenAIServiceTier(params, options?.serviceTier, model);
	const hasDeclaredTools = (context.tools?.length ?? 0) > 0;
	if (hasDeclaredTools) {
		params.tools = convertOpenAICodexResponsesTools(
			context.tools ?? [],
			model,
			hasResponsesVideoItems(params.input as ResponseInput | undefined),
		);
	} else if (!responsesLite) {
		params.tools = [];
	}

	const systemPrompts = normalizeSystemPrompts(context.systemPrompt);
	if (systemPrompts.length > 0) {
		params.instructions = `You are Codex, an agent based on GPT-6. You and the user share a workspace, and your job is to collaborate with them until their intended goal is completely handled.\n\n---\n\n${systemPrompts[0]}`;
	}
	const developerMessages = prewarm ? [] : systemPrompts.slice(1);
	if (options?.clientMetadata && Object.keys(options.clientMetadata).length > 0) {
		params.client_metadata = { ...options.clientMetadata };
	}
	const verbosity = policy.codexDefaultVerbosity;
	const summary = policy.codexDefaultSummary;
	const codexOptions: CodexRequestOptions = {
		...codexReasoningControls(model, options),
		reasoningSummary:
			options?.reasoningSummary !== undefined
				? options.reasoningSummary
				: !model.reasoning || summary === "none"
					? null
					: summary === "concise" || summary === "detailed"
						? summary
						: "auto",
		textVerbosity:
			verbosity === "low" || verbosity === "medium" || verbosity === "high"
				? (options?.textVerbosity ?? verbosity)
				: undefined,
		include: options?.include,
		responsesLite,
	};

	const body = await transformRequestBody(params, model, codexOptions, { developerMessages, compatible });
	body.reasoning ??= {};
	const requested = body.reasoning.effort;
	const providerState = getCodexProviderSessionState(options?.providerSessionState);
	if (effort && requested !== undefined && body.input) {
		const key = (id: string) => `${model.id}\u0000${id}`;
		// A different sampling model retires the old pin, even if we later switch back.
		if (providerState && sessionId && !fork && !providerState.effortControls.has(key(sessionId))) {
			releaseOpenAIEffortControlSession(providerState.effortControls, sessionId);
		}
		const state =
			providerState && sessionId
				? resolveOpenAIEffortControlState(
						providerState.effortControls,
						key,
						sessionId,
						parentId,
						fork,
						options?.parentProviderSessionState
							? peekCodexProviderSessionState(options.parentProviderSessionState)?.effortControls
							: providerState.effortControls,
					)
				: undefined;
		const pin = state?.baseEffort;
		const levels = getSupportedEfforts(model);
		const pinned =
			pin !== undefined &&
			(pin === requested || !levels.length || levels.some(level => codexWireEffort(model, level) === pin));
		const base = pinned ? pin : requested;
		const selected = options?.minimizeEffort && pinned ? (lowestCodexWireEffort(model) ?? requested) : requested;
		effort.selected = selected;
		body.reasoning.effort = base;
		if (!prewarm && !options?.codexCompaction && !snapshot)
			effort.plan(body.input, base, selected, pinned, compatible.threadId);
		if (state) {
			state.baseEffort = base;
			state.currentEffort = selected;
		}
	} else if (providerState && sessionId && !fork && !prewarm) {
		releaseOpenAIEffortControlSession(providerState.effortControls, sessionId);
	}
	if (body.input) {
		if (!prewarm && (!fork || snapshot)) {
			body.input = replayCodexRejectedAudio(
				options?.providerSessionState,
				compatible.threadId,
				model.provider,
				body.input,
			);
		}
		normalizeCodexUpdates(body.input, updates);
	}
	return { body, effort };
}

async function openInitialCodexEventStream(
	model: Model<"codex-compatible-responses">,
	options: OpenAICodexResponsesOptions | undefined,
	requestSetup: CodexRequestSetup,
	requestContext: CodexRequestContext,
): Promise<{
	eventStream: AsyncGenerator<Record<string, unknown>>;
	requestBodyForState: RequestBody;
	transport: CodexTransport;
}> {
	const { transformedBody, websocketState } = requestContext;
	if (websocketState?.prewarm) {
		// A speculative send owns this socket until its terminal event. Never replay
		// that send over SSE or charge its failure to the real request's retry budget.
		try {
			await raceWithSignal(websocketState.prewarm, requestSetup.requestSignal);
		} catch (error) {
			requestSetup.requestSignal.throwIfAborted();
			logger.debug("Codex prefix prewarm unavailable", { error: toError(error).message });
		}
	}
	if (websocketState && shouldUseCodexWebSocket(model, websocketState, options?.preferWebsockets)) {
		const websocketRetryBudget = options?.maxHttpAttempts === 1 ? 0 : CODEX_WEBSOCKET_RETRY_BUDGET;
		let websocketRetries = 0;
		while (true) {
			try {
				return await openCodexWebSocketTransport(
					model,
					options,
					requestContext,
					requestSetup,
					websocketState,
					websocketRetries,
				);
			} catch (error) {
				if (!(error instanceof CodexWebSocketTransportError)) throw error;
				// Another request owns the shared socket: send this one over SSE and
				// leave the socket and session state to that request.
				if (error instanceof CodexWebSocketBusyError) break;
				const fatalWebSocketMessage = error.message.toLowerCase();
				const isFatal = CODEX_WEBSOCKET_FATAL_PATTERNS.some(pattern =>
					fatalWebSocketMessage.includes(pattern.toLowerCase()),
				);
				const activateFallback = isFatal || websocketRetries >= websocketRetryBudget;
				recordCodexWebSocketFailure(websocketState, activateFallback);
				CODEX_DEBUG &&
					logger.debug("[codex] codex websocket fallback", {
						error: error.message,
						retry: websocketRetries,
						retryBudget: websocketRetryBudget,
						activated: activateFallback,
						fatal: isFatal,
					});
				if (!activateFallback) {
					websocketRetries += 1;
					await scheduler.wait(CODEX_WEBSOCKET_RETRY_DELAY_MS * Math.max(1, websocketRetries), {
						signal: requestSetup.requestSignal,
					});
					continue;
				}
				break;
			}
		}
	} else if (websocketState) {
		releaseIdleCodexWebSocket(websocketState);
	}
	try {
		return await openCodexSseTransport(model, requestContext, requestSetup, options, websocketState, transformedBody);
	} catch (error) {
		if (!dropRejectedCodexAccessPrograms(transformedBody, model, requestContext.accountId, error)) {
			throw error;
		}
		return openCodexSseTransport(model, requestContext, requestSetup, options, websocketState, transformedBody);
	}
}

/**
 * Read the frozen cache-defining root and resolved Responses Lite flag recorded by
 * the last live main Codex turn on this session so forked V2 compaction extends
 * the exact same root and encoding.
 */
export function getOpenAICodexLivePrefix(
	model: Model<"codex-compatible-responses">,
	sessionId: string | undefined,
	providerSessionState: Map<string, ProviderSessionState> | undefined,
): { readonly root: Readonly<Record<string, unknown>>; readonly responsesLite: boolean } | undefined {
	const transportSessionId = normalizeOpenAIPromptCacheKey(sessionId);
	if (!transportSessionId || !providerSessionState) return undefined;
	const state = peekCodexProviderSessionState(providerSessionState);
	if (!state) return undefined;
	const baseUrl = model.baseUrl || CODEX_COMPATIBLE_BASE_URL;
	const entry = state.livePrefixes.get(`${baseUrl}:${model.id}:${transportSessionId}`);
	return entry ? { root: entry.root, responsesLite: entry.responsesLite } : undefined;
}

/**
 * Open a provider-native V2 compaction stream through Codex's WebSocket-first
 * transport, replaying WebSocket transport failures over SSE.
 */
export async function openCodexCompactionEventStream(
	model: Model<"codex-compatible-responses">,
	body: OpenAICodexCompactionBody,
	options: OpenAICodexCompactionStreamOptions,
): Promise<AsyncGenerator<Record<string, unknown>>> {
	const requestSetup = createRequestSetup(options);
	let requestContext: CodexRequestContext | undefined;
	let initial: {
		eventStream: AsyncGenerator<Record<string, unknown>>;
		requestBodyForState: RequestBody;
		transport: CodexTransport;
	};
	try {
		requestContext = createCodexRequestContext(model, body as RequestBody, options, {
			cursorRole: options.isolateCompactionTransport ? "fork" : "main",
			responsesLite: options.responsesLite,
		});
		initial = await openInitialCodexEventStream(model, options, requestSetup, requestContext);
	} catch (error) {
		if (requestContext?.websocketState && codexAudioFailure(error)) {
			resetCodexWebSocketAppendState(requestContext.websocketState);
		}
		requestSetup.requestAbortController.abort();
		requestContext?.closeCursor?.();
		throw error;
	}

	if (requestContext.websocketState) {
		requestContext.websocketState.lastTransport = initial.transport;
		// The compaction request may use the existing append baseline, but the
		// replacement history makes that baseline stale for the next normal turn.
		resetCodexWebSocketAppendState(requestContext.websocketState);
	}
	return streamCodexCompactionEvents(model, options, requestSetup, requestContext, initial);
}

async function* streamCodexCompactionEvents(
	model: Model<"codex-compatible-responses">,
	options: OpenAICodexCompactionStreamOptions,
	requestSetup: CodexRequestSetup,
	requestContext: CodexRequestContext,
	initial: {
		eventStream: AsyncGenerator<Record<string, unknown>>;
		requestBodyForState: RequestBody;
		transport: CodexTransport;
	},
): AsyncGenerator<Record<string, unknown>> {
	let completed = false;
	const websocketState = requestContext.websocketState;
	const previousTurnState = requestContext.turnState.value;
	const previousModelsEtag = websocketState?.modelsEtag;
	try {
		if (initial.transport === "websocket") {
			// Do not expose a WebSocket attempt until it finishes: an SSE replay
			// must replace, not extend, any partial compaction output.
			const bufferedEvents: Array<Record<string, unknown>> = [];
			try {
				for await (const event of initial.eventStream) bufferedEvents.push(event);
			} catch (error) {
				if (
					options.signal?.aborted ||
					!(error instanceof CodexWebSocketTransportError) ||
					options.allowPostSendSseReplay === false
				) {
					throw error;
				}
				const state = requestContext.websocketState;
				if (state && !(error instanceof CodexWebSocketBusyError)) recordCodexWebSocketFailure(state, true);
				const fallback = await openCodexSseTransport(model, requestContext, requestSetup, options, state);
				if (state) state.lastTransport = fallback.transport;
				yield* drainCodexCompactionEvents(fallback.eventStream, requestContext);
				completed = true;
				return;
			}
			const failure = bufferedEvents.findLast(event => event.type === "error" || event.type === "response.failed");
			if (
				failure !== undefined &&
				dropRejectedCodexAccessPrograms(
					requestContext.transformedBody,
					model,
					requestContext.accountId,
					createCodexProviderStreamError(failure),
				)
			) {
				const replay = await openCodexSseTransport(model, requestContext, requestSetup, options, websocketState);
				if (websocketState) websocketState.lastTransport = replay.transport;
				yield* drainCodexCompactionEvents(replay.eventStream, requestContext);
				completed = true;
				return;
			}
			// Apply metadata only once the WebSocket attempt succeeded: a discarded
			// attempt must not leak its `x-codex-turn-state` into the session.
			for (const event of bufferedEvents) {
				applyCodexCompactionResponseMetadata(requestContext, event);
				yield event;
			}
		} else {
			yield* drainCodexCompactionEvents(initial.eventStream, requestContext);
		}
		completed = true;
	} finally {
		if (!completed) {
			requestSetup.requestAbortController.abort();
			requestContext.turnState.value = previousTurnState;
			if (websocketState) websocketState.modelsEtag = previousModelsEtag;
		}
		requestContext.closeCursor?.();
	}
}

/**
 * Capture `x-codex-turn-state`/`x-models-etag` response metadata after a
 * compaction attempt succeeds.
 */
function applyCodexCompactionResponseMetadata(
	requestContext: CodexRequestContext,
	event: Record<string, unknown>,
): void {
	if (!isCodexHeaderMetadataEvent(event.type)) return;
	updateCodexSessionMetadataFromHeaders(
		requestContext.turnState,
		requestContext.websocketState,
		toWebSocketHeaders(event.headers),
	);
}

async function* drainCodexCompactionEvents(
	events: AsyncGenerator<Record<string, unknown>>,
	requestContext: CodexRequestContext,
): AsyncGenerator<Record<string, unknown>> {
	for await (const event of events) {
		applyCodexCompactionResponseMetadata(requestContext, event);
		yield event;
	}
}
function matchSentMail(context: CodexRequestContext, body: RequestBody, carried?: readonly InputItem[]): void {
	if (!context.mail && !context.partialOutput) return;
	const projection = context.mail?.project(body.input, carried);
	context.matchedMail = projection?.matchedMail;
	const encoded = body.client_metadata?.[OPENAI_HEADERS.TURN_METADATA];
	if (!encoded || !body.client_metadata) return;
	const metadata = JSON.parse(encoded) as Record<string, unknown>;
	metadata.predecessor_response_ids = context.partialOutput ? undefined : projection?.predecessorIds;
	body.client_metadata[OPENAI_HEADERS.TURN_METADATA] = boundedCodexTurnMetadata(metadata);
}

async function openCodexWebSocketTransport(
	model: Model<"codex-compatible-responses">,
	options: OpenAICodexResponsesOptions | undefined,
	requestContext: CodexRequestContext,
	requestSetup: CodexRequestSetup,
	websocketState: CodexWebSocketSessionState,
	retry: number,
): Promise<{
	eventStream: AsyncGenerator<Record<string, unknown>>;
	requestBodyForState: RequestBody;
	transport: CodexTransport;
}> {
	const onSseEvent = codexRawEventObserver(options, model);
	let canAppendBeforeRequest = websocketState.canAppend === true;
	let chainedBody = buildCodexChainedRequestBody(requestContext.transformedBody, websocketState);
	const websocketHeaders = createCodexHeaders(
		requestContext.requestHeaders,
		requestContext.accountId,
		requestContext.apiKey,
		requestContext.url,
		requestContext.transportSessionId,
		"websocket",
		requestContext.turnState,
		requestContext.responsesLite,
		requestContext.requestMetadata,
		await getCodexAttestationHeader(requestContext.accountId),
		requestContext.transformedBody,
	);
	// One socket carries one request at a time. While another request on this
	// session streams over it, reusing, replacing, or closing it would cut that
	// request off, so this one goes over SSE instead.
	if (websocketState.connection?.hasActiveRequest()) {
		throw new CodexWebSocketBusyError("websocket request already in progress");
	}
	// Accepted steering belongs to whichever request ends up owning the socket,
	// so it is only consumed once this request takes it (see `onOwned` below).
	const steered = websocketState.acceptedSteering;
	const onOwned = () => {
		if (websocketState.acceptedSteering === steered) websocketState.acceptedSteering = undefined;
	};
	let websocketConnection = await getOrCreateCodexWebSocketConnection(
		websocketState,
		requestContext.turnState,
		toWebSocketUrl(requestContext.url),
		websocketHeaders,
		model.provider,
		{ signal: requestSetup.requestSignal, captureResponseHeaders: options?.onResponse !== undefined },
	);
	let releaseReservation = websocketConnection.reserveForRequest();
	try {
		// Reconnecting (closed socket, idle eviction, token refresh, or route
		// change) resets `canAppend`; discard any delta built against the old socket.
		if (!websocketState.canAppend) {
			canAppendBeforeRequest = false;
			chainedBody = requestContext.transformedBody;
		}
		// Input the server already holds for a chained request (everything before
		// the delta); a hook that drops `previous_response_id` must resend it.
		const fullInput = requestContext.transformedBody.input ?? [];
		let chainCarriedInput: InputItem[] = chainedBody.previous_response_id
			? fullInput.slice(0, fullInput.length - (chainedBody.input?.length ?? 0))
			: [];
		const timeouts: CodexWebSocketRequestTimeouts = {
			idleTimeoutMs: requestSetup.websocketIdleTimeoutMs,
			firstEventTimeoutMs: requestSetup.websocketFirstEventTimeoutMs,
		};
		// Steering accepted for the previous response lives only on the socket that
		// accepted it; a replaced socket lost it, so the input is plain history.
		const steers = steered?.connection === websocketConnection ? steered.steers : [];
		const liveSteers = steers.filter(steer => !websocketConnection.hasFailedSteer([steer.id]));
		if (liveSteers.length > 0) {
			requestContext.audioReplayBlocked = true;
			const plan = planSteeredRequest(
				chainedBody.previous_response_id ? chainedBody.input : undefined,
				liveSteers.flatMap(steer => steer.items),
			);
			if (plan.kind === "attach") {
				const notification = websocketConnection.notifyHandshake(options?.onResponse, model);
				if (notification) await notification;
				recordCodexTurnRequestDiagnostics(websocketState, chainedBody, "websocket", canAppendBeforeRequest);
				requestContext.rawRequestDump.body = chainedBody;
				return {
					eventStream: websocketConnection.streamRequest(
						{ attachSteerIds: liveSteers.map(steer => steer.id) },
						timeouts,
						requestSetup.requestSignal,
						onSseEvent,
						onOwned,
						releaseReservation,
					),
					requestBodyForState: cloneJsonTree(requestContext.transformedBody),
					transport: "websocket",
				};
			}
			if (plan.kind === "create") {
				// The server prepends the accepted steering itself; it is carried too.
				const delta = chainedBody.input ?? [];
				chainCarriedInput = [...chainCarriedInput, ...delta.filter(item => !plan.input.includes(item))];
				chainedBody = { ...chainedBody, input: plan.input };
			} else {
				// The server continues from input this request cannot line up with; a
				// fresh socket drops its queue and the full transcript carries the input.
				releaseReservation();
				websocketConnection.close("steering-discard");
				websocketState.connection = undefined;
				resetCodexWebSocketAppendState(websocketState);
				canAppendBeforeRequest = false;
				chainedBody = requestContext.transformedBody;
				websocketConnection = await getOrCreateCodexWebSocketConnection(
					websocketState,
					requestContext.turnState,
					toWebSocketUrl(requestContext.url),
					websocketHeaders,
					model.provider,
					{ signal: requestSetup.requestSignal, captureResponseHeaders: options?.onResponse !== undefined },
				);
				releaseReservation = websocketConnection.reserveForRequest();
			}
		}
		// WebSocket frames cannot carry per-request HTTP headers. Canonical Codex
		// request identity is already in `client_metadata`; connection-scoped
		// compatibility values that can change after the upgrade ride alongside it
		// on every `response.create`.
		let websocketRequest = codexWebSocketFrame(chainedBody, requestContext.responsesLite, requestContext.turnState);
		const beforeHook =
			options?.onPayload && hasCodexAudio(fullInput) ? cloneJsonTree(websocketRequest.input) : undefined;
		const replacementWebsocketRequest = await options?.onPayload?.(websocketRequest, model);
		if (replacementWebsocketRequest !== undefined) {
			websocketRequest = replacementWebsocketRequest as RequestBody;
		}
		requestContext.recordSentLivePrefix?.(websocketRequest);
		// The hook dropped the chain: the server no longer holds the chained
		// prefix, so the frame must carry it. An untouched delta becomes the full
		// transcript; a rewritten one keeps the hook's edits after that prefix.
		if (chainedBody.previous_response_id && !websocketRequest.previous_response_id) {
			websocketRequest.input = [...chainCarriedInput, ...(websocketRequest.input ?? [])];
		}
		const carried =
			websocketRequest.previous_response_id &&
			websocketRequest.previous_response_id === chainedBody.previous_response_id
				? chainCarriedInput
				: undefined;
		if (
			options?.onPayload &&
			(websocketRequest.input !== chainedBody.input ||
				websocketRequest.previous_response_id !== chainedBody.previous_response_id ||
				(beforeHook && !Bun.deepEquals(beforeHook, websocketRequest.input)))
		) {
			requestContext.audioReplayBlocked = true;
		}
		if (options?.onPayload) matchSentMail(requestContext, websocketRequest, carried);
		recordCodexTurnRequestDiagnostics(websocketState, websocketRequest, "websocket", canAppendBeforeRequest);
		const requestBodyForState = cloneJsonTree(
			options?.onPayload
				? {
						...requestContext.transformedBody,
						input: carried?.length ? [...carried, ...(websocketRequest.input ?? [])] : websocketRequest.input,
					}
				: requestContext.transformedBody,
		);
		// `onPayload` may rewrite the outgoing frame (e.g. drop `stream_options` or
		// change `service_tier`); recorded state must reflect what was actually
		// sent — the sequential-cutoff summary decoder and the served-tier
		// fallback key off it.
		if (websocketRequest.stream_options === undefined) {
			delete requestBodyForState.stream_options;
		} else {
			requestBodyForState.stream_options = websocketRequest.stream_options;
		}
		if (websocketRequest.service_tier === undefined) {
			delete requestBodyForState.service_tier;
		} else {
			requestBodyForState.service_tier = websocketRequest.service_tier;
		}
		requestContext.rawRequestDump.body = websocketRequest;
		CODEX_DEBUG &&
			logger.debug("[codex] codex websocket request", {
				url: toWebSocketUrl(requestContext.url),
				model: requestContext.transformedBody.model,
				reasoningEffort: requestContext.transformedBody.reasoning?.effort ?? null,
				headers: redactHeaders(websocketHeaders),
				sentTurnState: websocketRequest.client_metadata?.[X_CODEX_TURN_STATE_HEADER] !== undefined,
				sentModelsEtagHeader: websocketHeaders.has(X_MODELS_ETAG_HEADER),
				requestType: websocketRequest.type,
				retry,
				retryBudget: CODEX_WEBSOCKET_RETRY_BUDGET,
			});
		const notification = websocketConnection.notifyHandshake(options?.onResponse, model);
		if (notification) await notification;
		const eventStream = websocketConnection.streamRequest(
			{ send: withCodexRoutingFieldsFirst(websocketRequest, model.api) },
			timeouts,
			requestSetup.requestSignal,
			onSseEvent,
			onOwned,
			releaseReservation,
		);
		return {
			eventStream,
			requestBodyForState,
			transport: "websocket",
		};
	} catch (error) {
		releaseReservation();
		throw error;
	}
}

function getCodexTurnStartedAtUnixMs(context: Context): number {
	for (let i = context.messages.length - 1; i >= 0; i--) {
		const message = context.messages[i];
		if (message?.role === "user" && Number.isFinite(message.timestamp)) {
			return Math.trunc(message.timestamp);
		}
	}
	return Date.now();
}

/** An observer enables raw wire capture, so leave it absent unless the caller wants those frames. */
function codexRawEventObserver(
	options: OpenAICodexResponsesOptions | undefined,
	model: Model<"codex-compatible-responses">,
): ((event: RawSseEvent) => void) | undefined {
	return options?.onSseEvent ? event => options.onSseEvent?.(event, model) : undefined;
}

async function openCodexSseTransport(
	model: Model<"codex-compatible-responses">,
	requestContext: CodexRequestContext,
	requestSetup: CodexRequestSetup,
	options: OpenAICodexResponsesOptions | undefined,
	state: CodexWebSocketSessionState | undefined,
	body = requestContext.transformedBody,
): Promise<{
	eventStream: AsyncGenerator<Record<string, unknown>>;
	requestBodyForState: RequestBody;
	transport: CodexTransport;
}> {
	const open = async (wireBody: RequestBody) => {
		// Keep the 400 dump honest: record the body actually sent on the wire.
		requestContext.rawRequestDump.body = wireBody;
		return requestSetup.wrapCodexSseStream(
			await openCodexSseEventStream(
				requestContext.url,
				requestContext.requestHeaders,
				requestContext.accountId,
				requestContext.apiKey,
				requestContext.transportSessionId,
				wireBody,
				state,
				requestContext.turnState,
				requestContext.responsesLite,
				requestContext.requestMetadata,
				requestSetup.requestSignal,
				requestSetup.firstEventTimeoutMs,
				options?.maxHttpAttempts ?? options?.codexSseMaxAttempts,
				codexRawEventObserver(options, model),
				options?.fetch ?? fetch,
				options?.onResponse
					? response => notifyProviderResponse(options, response, model, response.headers.get("x-request-id"))
					: undefined,
				retry => notifyProviderRetry(options, model, retry),
			),
		);
	};
	const canAppendBeforeRequest = state?.canAppend === true;
	let wireBody = body;
	const beforeHook = options?.onPayload && hasCodexAudio(wireBody.input) ? cloneJsonTree(wireBody.input) : undefined;
	const replacementWireBody = await options?.onPayload?.(wireBody, model);
	if (replacementWireBody !== undefined) {
		wireBody = replacementWireBody as RequestBody;
	}
	if (wireBody.input !== body.input || (beforeHook && !Bun.deepEquals(beforeHook, wireBody.input))) {
		requestContext.audioReplayBlocked = true;
	}
	if (options?.onPayload) matchSentMail(requestContext, wireBody);
	requestContext.recordSentLivePrefix?.(wireBody);
	recordCodexTurnRequestDiagnostics(state, wireBody, "sse", canAppendBeforeRequest);
	// SSE turns never chain, so later reads need only the per-turn knobs (summary
	// delivery, service tier); copying the whole transcript would be wasted work.
	const requestBodyForState: RequestBody = {
		model: wireBody.model,
		stream_options: wireBody.stream_options ? { ...wireBody.stream_options } : undefined,
		service_tier: wireBody.service_tier,
	};
	return { eventStream: await open(wireBody), requestBodyForState, transport: "sse" };
}

function isJsonWhitespaceOnly(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x20) {
			return false;
		}
	}
	return true;
}

function createOutputBlockForItem(item: CodexEventItem): CodexOutputBlock | null {
	if (item.type === "reasoning") {
		return { type: "thinking", thinking: "" };
	}
	if (item.type === "message") {
		const phase = parseAssistantMessagePhase(item.phase);
		return { type: "text", text: "", textSignature: encodeTextSignatureV1(item.id, phase) };
	}
	if (item.type === "function_call") return functionCallStreamingBlock(item, item.name);
	if (item.type === "computer_call") return computerCallStreamingBlock(item);
	if (item.type === "video_metadata_call") return videoMetadataCallStreamingBlock(item);
	if (item.type === "video_read_call") return videoReadCallStreamingBlock(item);
	if (item.type === "custom_tool_call") return customToolCallStreamingBlock(item);
	return null;
}

function getOutputBlockStartEventType(block: CodexOutputBlock): "thinking_start" | "text_start" | "toolcall_start" {
	if (block.type === "thinking") return "thinking_start";
	if (block.type === "text") return "text_start";
	return "toolcall_start";
}

const CODEX_APPEND_PRESERVING_REJECTION_CODES: Record<string, true> = {
	rate_limit_exceeded: true,
	slow_down: true,
};

function isCodexStalePreviousResponseError(error: unknown): boolean {
	if (isOpenAIResponsesStalePreviousResponseError(error)) return true;
	// Some Codex proxies report their own code for an expired response anchor.
	return error instanceof Error && "code" in error && error.code === "codex_previous_response_stale";
}

function shouldPreserveCodexWebSocketAppendState(context: CodexStreamFailureContext, error: unknown): boolean {
	if (!(error instanceof CodexProviderStreamError) || !error.code) return false;
	const state = context.requestContext.websocketState;
	return (
		Object.hasOwn(CODEX_APPEND_PRESERVING_REJECTION_CODES, error.code.toLowerCase()) &&
		context.runtime?.transport === "websocket" &&
		state?.canAppend === true &&
		state.lastRequest !== undefined &&
		state.lastResponseId !== undefined &&
		state.lastResponseItems !== undefined
	);
}

async function handleCodexStreamFailure(context: CodexStreamFailureContext, error: unknown): Promise<AssistantMessage> {
	const { output } = context;
	if (context.requestContext.websocketState && !shouldPreserveCodexWebSocketAppendState(context, error)) {
		resetCodexWebSocketAppendState(context.requestContext.websocketState);
		context.requestContext.websocketState.modelsEtag = undefined;
	}
	const result = await AIError.finalize(error, {
		api: context.model.api,
		provider: context.model.provider,
		model: context.model.id,
		signal: context.options?.signal,
		rawRequestDump: context.requestContext.rawRequestDump,
	});
	applyFinalizeResult(output, result);
	stampStreamTiming(output, context.startTime, context.firstTokenTime);
	return output;
}

/**
 * Owns one `streamCodexCompatibleResponses` call: the request scaffolding
 * (model/output/stream/options/request context) plus the per-attempt
 * {@link CodexStreamRuntime}. Drives the event loop in {@link process}, applies
 * the transport-fallback / retry recovery ladder, and emits the final message
 * in {@link finalize}. The runtime object is mutated in place across retries
 * (event stream and accumulators are swapped/reset), never reassigned.
 */
class CodexStreamProcessor {
	runtime: CodexStreamRuntime;
	model: Model<"codex-compatible-responses">;
	output: AssistantMessage;
	stream: AssistantMessageEventStream;
	options: OpenAICodexResponsesOptions | undefined;
	requestSetup: CodexRequestSetup;
	requestContext: CodexRequestContext;
	startTime: number;
	/** The request's tools: a custom tool call's input is read through its format ({@link customToolInput}). */
	tools: readonly Tool[] | undefined;
	firstTokenTime?: number;
	/** Submits caller steering to the response currently streaming. */
	#steerPump?: CodexSteerPump;
	/** Socket {@link #steerPump} submits through. */
	#steerConnection?: CodexWebSocketConnection;
	/** A replaced attempt accepted steering its socket may still act on. */
	#steerTainted = false;
	sawOutputItem = false;

	constructor(init: {
		runtime: CodexStreamRuntime;
		model: Model<"codex-compatible-responses">;
		output: AssistantMessage;
		stream: AssistantMessageEventStream;
		options: OpenAICodexResponsesOptions | undefined;
		requestSetup: CodexRequestSetup;
		requestContext: CodexRequestContext;
		startTime: number;
		tools: readonly Tool[] | undefined;
	}) {
		this.runtime = init.runtime;
		this.model = init.model;
		this.output = init.output;
		this.stream = init.stream;
		this.options = init.options;
		this.requestSetup = init.requestSetup;
		this.requestContext = init.requestContext;
		this.startTime = init.startTime;
		this.tools = init.tools;
	}

	/**
	 * Whether the request actually sent (post-`onPayload`) opted into
	 * sequential-cutoff summary delivery. Atomic `.done` events are preferred;
	 * incremental deltas remain buffered as a compatibility fallback when a
	 * transport emits them instead.
	 */
	get #sequentialCutoffSummaries(): boolean {
		return this.runtime.requestBodyForState.stream_options?.reasoning_summary_delivery === "sequential_cutoff";
	}

	async process(started = false): Promise<CodexStreamCompletion> {
		const { output, stream } = this;
		if (!started) stream.push({ type: "start", partial: output });

		while (true) {
			try {
				let firstTokenTime = this.firstTokenTime;
				for await (const rawEvent of this.runtime.eventStream) {
					firstTokenTime = this.#handleStreamEvent(rawEvent, firstTokenTime);
					if (this.runtime.sawTerminalEvent) break;
				}
				if (!this.runtime.sawTerminalEvent) {
					CODEX_DEBUG &&
						logger.debug("[codex] codex stream ended unexpectedly", {
							transport: this.runtime.transport,
							terminalEventSeen: false,
							unexpectedStreamEnd: true,
							sentTurnStateHeader: Boolean(this.requestContext.turnState.value),
							sentModelsEtagHeader: Boolean(this.requestContext.websocketState?.modelsEtag),
						});
					throw new CodexProviderStreamError("Codex stream ended before terminal completion event", true);
				}
				await this.#settleSteering(true);
				return { firstTokenTime };
			} catch (error) {
				// The failed attempt's response no longer takes input; a retry
				// steers its own response.
				const steered = await this.#retireSteering();
				if (steered) this.requestContext.audioReplayBlocked = true;
				this.#stopSteeringOnNativeLaneRejection(error, steered);
				// An item may already have entered history without an accepted terminal response.
				if (this.sawOutputItem && !this.requestContext.partialOutput) {
					this.requestContext.partialOutput = true;
					if (this.options?.codexSamplingAttempt) this.options.codexSamplingAttempt.partial = true;
					matchSentMail(this.requestContext, this.requestContext.transformedBody);
				}
				const recovered = await this.#recoverStreamError(error);
				if (!recovered) {
					await this.#settleSteering(false);
					throw error;
				}
				stream.push({ type: "start", partial: output });
			}
		}
	}

	#handleStreamEvent(rawEvent: Record<string, unknown>, firstTokenTime: number | undefined): number | undefined {
		const { output, stream } = this;
		const eventType = typeof rawEvent.type === "string" ? rawEvent.type : "";
		if (
			eventType.startsWith("response.output_item.") ||
			eventType.endsWith(".delta") ||
			eventType.startsWith("response.content_part.")
		) {
			this.requestContext.audioReplayBlocked = true;
		}
		if (!eventType) return firstTokenTime;

		if (eventType === "response.created") {
			this.#startSteering(rawEvent);
			return firstTokenTime;
		}

		if (eventType === "response.output_item.added") {
			this.runtime.toolInputGuard = undefined;
			if (!firstTokenTime) firstTokenTime = performance.now();
			const item = rawEvent.item as CodexEventItem;
			this.runtime.currentItem = item;
			this.runtime.currentBlock = createOutputBlockForItem(item);
			let contentIndex = -1;
			if (this.runtime.currentBlock) {
				output.content.push(this.runtime.currentBlock);
				contentIndex = output.content.length - 1;
			}
			// Track every open item by every stable key the wire gives us. `item.id`
			// is best; `output_index` preserves idless function/custom tool calls and
			// keeps their final args authoritative when only `output_item.done`
			// carries the full payload.
			const itemId = "id" in item && typeof item.id === "string" ? item.id : undefined;
			const outputIndex =
				typeof rawEvent.output_index === "number" && Number.isFinite(rawEvent.output_index)
					? Math.trunc(rawEvent.output_index)
					: undefined;
			const entry: CodexOpenItem = { item, block: this.runtime.currentBlock, contentIndex, itemId, outputIndex };
			this.runtime.nativeOutputEntries.push(entry);
			this.runtime.currentEntry = entry;
			if (itemId) this.runtime.openItems.set(itemId, entry);
			if (outputIndex !== undefined) this.runtime.openItemsByOutputIndex.set(outputIndex, entry);
			if (!this.runtime.currentBlock) return firstTokenTime;
			stream.push({
				type: getOutputBlockStartEventType(this.runtime.currentBlock),
				contentIndex,
				partial: output,
			});
			return firstTokenTime;
		}

		if (eventType === "response.reasoning_summary_part.added") {
			if (this.#sequentialCutoffSummaries) return firstTokenTime;
			const entry = this.runtime.openItemForEvent(rawEvent);
			if (entry?.item.type === "reasoning") {
				appendReasoningSummaryPart(entry.item, rawEvent.part as ResponseReasoningItem.Summary | undefined);
			}
			return firstTokenTime;
		}
		if (eventType === "response.reasoning_summary_text.delta") {
			const entry = this.runtime.openItemForEvent(rawEvent);
			const delta = typeof rawEvent.delta === "string" ? rawEvent.delta : "";
			if (this.#sequentialCutoffSummaries) {
				// Some Codex transports still emit incremental summary deltas even
				// after opting into sequential-cutoff delivery. Buffer them until
				// output_item.done so atomic `.done` events can supersede them
				// without duplicate UI output.
				this.runtime.queueSummaryDelta(entry, delta);
				return firstTokenTime;
			}
			if (entry?.item.type === "reasoning" && entry.block?.type === "thinking") {
				appendReasoningSummaryTextDelta(entry.item, entry.block, delta, stream, output, entry.contentIndex);
			}
			return firstTokenTime;
		}

		if (eventType === "response.reasoning_summary_text.done") {
			// Outside the cutoff contract the text already streamed via `.delta`.
			if (!this.#sequentialCutoffSummaries) return firstTokenTime;
			const entry = this.runtime.openItemForEvent(rawEvent);
			if (entry?.item.type === "reasoning" && entry.block?.type === "thinking") {
				this.runtime.takeSummaryDeltas(entry);
				if (!firstTokenTime) firstTokenTime = performance.now();
				const summaryIndex =
					typeof rawEvent.summary_index === "number" && Number.isFinite(rawEvent.summary_index)
						? Math.trunc(rawEvent.summary_index)
						: 0;
				applyReasoningSummaryDone(
					this.runtime.cutoffSummaries,
					entry.block,
					typeof rawEvent.text === "string" ? rawEvent.text : "",
					summaryIndex,
					stream,
					output,
					entry.contentIndex,
				);
			}
			return firstTokenTime;
		}

		if (eventType === "response.reasoning_text.delta") {
			const entry = this.runtime.openItemForEvent(rawEvent);
			const delta = typeof rawEvent.delta === "string" ? rawEvent.delta : "";
			if (entry?.item.type === "reasoning" && entry.block?.type === "thinking") {
				entry.block.thinking += delta;
				stream.push({
					type: "thinking_delta",
					contentIndex: entry.contentIndex,
					delta,
					partial: output,
				});
			}
			return firstTokenTime;
		}

		if (eventType === "response.reasoning_summary_part.done") {
			const entry = this.runtime.openItemForEvent(rawEvent);
			if (this.#sequentialCutoffSummaries) {
				if (entry && this.runtime.pendingSummaryDeltas.has(entry)) this.runtime.queueSummaryDelta(entry, "\n\n");
				return firstTokenTime;
			}
			if (entry?.item.type === "reasoning" && entry.block?.type === "thinking") {
				appendReasoningSummaryPartDone(entry.item, entry.block, stream, output, entry.contentIndex);
			}
			return firstTokenTime;
		}

		if (eventType === "response.content_part.added") {
			const entry = this.runtime.openItemForEvent(rawEvent);
			if (entry?.item.type === "message") {
				appendMessageContentPart(entry.item, rawEvent.part as ResponseOutputMessage["content"][number] | undefined);
			}
			return firstTokenTime;
		}

		if (eventType === "response.output_text.delta" || eventType === "response.refusal.delta") {
			const entry = this.runtime.openItemForEvent(rawEvent);
			if (entry?.item.type === "message" && entry.block?.type === "text") {
				appendMessageTextDelta(
					entry.item,
					entry.block,
					typeof rawEvent.delta === "string" ? rawEvent.delta : "",
					stream,
					output,
					entry.contentIndex,
					eventType === "response.refusal.delta" ? "refusal" : "output_text",
				);
			}
			return firstTokenTime;
		}

		if (
			eventType === "response.function_call_arguments.delta" ||
			eventType === "response.custom_tool_call_input.delta"
		) {
			const itemType = eventType === "response.function_call_arguments.delta" ? "function_call" : "custom_tool_call";
			const interruption = this.runtime.handleToolInputDelta(rawEvent, itemType, stream, output, this.tools);
			if (interruption) {
				this.runtime.websocketState?.connection?.close("degenerate-tool-call");
				throw new CodexDegenerateToolCallError(interruption.message);
			}
			return firstTokenTime;
		}

		if (eventType === "response.function_call_arguments.done") {
			this.runtime.toolInputGuard = undefined;
			this.runtime.handleToolCallArgumentsDone(rawEvent);
			return firstTokenTime;
		}

		if (eventType === "response.custom_tool_call_input.done") {
			this.runtime.toolInputGuard = undefined;
			this.runtime.handleCustomToolCallInputDone(rawEvent, this.tools);
			return firstTokenTime;
		}

		if (eventType === "response.output_item.done") {
			this.runtime.toolInputGuard = undefined;
			if (this.requestContext.requestMetadata?.internal) this.sawOutputItem = true;
			this.#handleOutputItemDone(rawEvent);
			return firstTokenTime;
		}

		if (eventType === "response.completed" || eventType === "response.done" || eventType === "response.incomplete") {
			this.#handleResponseCompleted(rawEvent);
			return firstTokenTime;
		}

		if (isCodexHeaderMetadataEvent(eventType)) {
			// WebSocket frames carry no per-response HTTP headers; the backend
			// mirrors them into this event's `headers`. Capture only the first
			// non-empty `x-codex-turn-state` so same-turn follow-ups keep the
			// server's original sticky-routing token on either transport.
			updateCodexSessionMetadataFromHeaders(
				this.requestContext.turnState,
				this.requestContext.websocketState,
				toWebSocketHeaders(rawEvent.headers),
			);
			const moderation = asRecord(rawEvent.metadata)?.[CODEX_MODERATION_METADATA_KEY];
			if (moderation !== undefined) {
				try {
					this.options?.onModerationMetadata?.(moderation);
				} catch {
					// Diagnostic observer: failures must not disturb the stream.
				}
			}
			return firstTokenTime;
		}

		if (eventType === "error" || eventType === "response.failed") {
			throw markCodexAudioFailure(createCodexProviderStreamError(rawEvent), rawEvent);
		}

		return firstTokenTime;
	}

	/** The server-side turn lane this request runs on: what the endpoint sees, not the local model entry. */
	get #steeringLaneKey(): string {
		const { url, transformedBody, accountId, apiKey, responsesLite } = this.requestContext;
		return JSON.stringify([url, transformedBody.model, getCodexCredentialKey(accountId, apiKey), responsesLite]);
	}

	/** Start delivering caller steering into the response `response.created` announced. */
	#startSteering(rawEvent: Record<string, unknown>): void {
		const source = this.options?.liveSteering;
		const state = this.runtime.websocketState;
		const connection = state?.connection;
		const responseId = asRecord(rawEvent.response)?.id;
		if (
			!source ||
			!connection ||
			state?.steeringUnsupported ||
			this.#steerPump ||
			typeof responseId !== "string" ||
			this.runtime.transport !== "websocket" ||
			!this.model.compat.supportsSteering ||
			unsupportedSteeringLanes.has(this.#steeringLaneKey)
		) {
			return;
		}
		this.#steerConnection = connection;
		this.#steerPump = new CodexSteerPump(source, connection, messages => {
			const compatible = createCodexInputContext(this.model, this.options);
			compatible.responsesLite = this.requestContext.responsesLite;
			const items = convertMessages(this.model, { messages: [...messages] }, compatible);
			compatible.turns?.finish(this.requestContext.requestMetadata?.turnId);
			return toSteerInputItems(items);
		});
		this.#steerPump.start(responseId);
	}

	/** Stop steering an attempt that is being replaced; anything it delivered taints its socket. */
	async #retireSteering(): Promise<boolean> {
		const pump = this.#steerPump;
		if (!pump) return false;
		this.#steerPump = undefined;
		const outcome = await pump.finish();
		if (outcome.accepted.length > 0 || outcome.uncertain) this.#steerTainted = true;
		return outcome.submitted;
	}

	/**
	 * Settle steering once the stream is over. Steering accepted for the final
	 * response is handed to the next request; anything the session cannot line
	 * up with the server's queue drops the socket so no stray successor streams
	 * into a later request.
	 */
	async #settleSteering(completed: boolean): Promise<void> {
		const pump = this.#steerPump;
		this.#steerPump = undefined;
		const outcome = pump ? await pump.finish() : undefined;
		const accepted = outcome?.accepted ?? [];
		const tainted = this.#steerTainted || outcome?.uncertain === true;
		const state = this.runtime.websocketState;
		const connection = this.#steerConnection;
		if (!state || !connection || (accepted.length === 0 && !tainted)) return;
		if (
			completed &&
			!tainted &&
			state.canAppend &&
			state.connection === connection &&
			state.lastResponseId === outcome?.responseId
		) {
			state.acceptedSteering = { connection, steers: accepted };
			return;
		}
		connection.close("steering-discard");
		if (state.connection === connection) state.connection = undefined;
		resetCodexWebSocketAppendState(state);
	}

	#flushSummaryDeltas(entry: CodexOpenItem | null): void {
		if (entry?.block?.type !== "thinking") return;
		for (const delta of this.runtime.takeSummaryDeltas(entry)) {
			entry.block.thinking += delta;
			entry.block.summary = true;
			this.stream.push({
				type: "thinking_delta",
				contentIndex: entry.contentIndex,
				delta,
				partial: this.output,
			});
		}
	}
	#handleOutputItemDone(rawEvent: Record<string, unknown>): void {
		const { runtime, output, stream } = this;
		const rawItem = rawEvent.item;
		if (!rawItem || typeof rawItem !== "object") return;
		const item = cloneJsonTree(rawItem) as CodexEventItem;
		if (item.type === "image_generation_call" && item.result) item.status = "completed";

		// Match the finalization to the OPEN ITEM that started this block, not the
		// singleton current — interleaved items can finish out of order, so the
		// most-recently-added block may belong to a sibling (#2619). Some Codex
		// function/custom tool items omit `id`; in that case `output_index` still
		// routes `output_item.done` to the block that received `output_item.added`.
		const itemId = "id" in item && typeof item.id === "string" ? item.id : "";
		const entry = (itemId ? runtime.openItems.get(itemId) : null) ?? runtime.openItemForEvent(rawEvent);
		const nativeOutputItem = item as unknown as Record<string, unknown>;
		if (entry) entry.nativeOutputItem = nativeOutputItem;
		else runtime.nativeOutputItems.push(nativeOutputItem);
		const block = entry?.block ?? null;
		const contentIndex = entry?.contentIndex ?? output.content.length - 1;

		if (item.type === "image_generation_call" && item.result) {
			appendResponsesImageResult(output, stream, item.result);
			runtime.closeOpenItem(entry);
			return;
		}

		if (item.type === "reasoning" && block?.type === "thinking") {
			this.#flushSummaryDeltas(entry);
			block.thinking = finalizeReasoningThinking(
				item,
				block.thinking,
				this.#sequentialCutoffSummaries ? this.runtime.cutoffSummaries : undefined,
			);
			block.thinkingSignature = JSON.stringify(item);
			settleReasoningSummary(item, block);
			stream.push({
				type: "thinking_end",
				contentIndex,
				content: block.thinking,
				partial: output,
			});
			runtime.closeOpenItem(entry);
			return;
		}

		if (item.type === "message" && block?.type === "text") {
			block.text = finalizeMessageText(item, block.text);
			const phase = parseAssistantMessagePhase(item.phase);
			block.textSignature = encodeTextSignatureV1(item.id, phase);
			stream.push({
				type: "text_end",
				contentIndex,
				content: block.text,
				partial: output,
			});
			runtime.closeOpenItem(entry);
			return;
		}

		/**
		 * Detach a finished call (a late/duplicate delta can no longer append to it or
		 * trip the whitespace-loop guard), mark the turn unsafe to replay over SSE,
		 * and emit its `toolcall_end`.
		 */
		const endToolCall = (toolCall: ToolCall, index: number): void => {
			runtime.closeOpenItem(entry);
			runtime.canSafelyReplayWebsocketOverSse = false;
			stream.push({ type: "toolcall_end", contentIndex: index, toolCall, partial: output });
		};

		if (item.type === "function_call") {
			const partial = block?.type === "toolCall" ? block[kStreamingPartialJson] : undefined;
			const toolCall: ToolCall = {
				type: "toolCall",
				id: encodeResponsesToolCallId(item.call_id, item.id),
				name: item.name,
				// An empty terminal item falls back to what `.delta`/`.done` already delivered.
				arguments: item.arguments
					? parseToolCallArguments(item.arguments)
					: block?.type === "toolCall" && !partial
						? block.arguments
						: parseToolCallArguments(partial),
				...(item.namespace ? { namespace: item.namespace } : {}),
			};
			item.arguments = replayableToolCallArguments(item.arguments, toolCall.arguments);
			if (block?.type === "toolCall") {
				// Persist the authoritative final args on the stored block; the throttled
				// delta parser may have left block.arguments stale (often `{}`).
				block.arguments = toolCall.arguments;
				if (item.namespace) block.namespace = item.namespace;
				clearStreamingPartialJson(block);
			}
			endToolCall(toolCall, contentIndex);
			return;
		}

		if (item.type === "computer_call") {
			const toolCall: ToolCall = {
				type: "toolCall",
				id: encodeResponsesToolCallId(item.call_id, item.id),
				name: "computer",
				arguments: {},
				providerMetadata: computerCallMetadata(item),
			};
			let resolvedContentIndex = contentIndex;
			if (block?.type === "toolCall") {
				block.id = toolCall.id;
				block.providerMetadata = toolCall.providerMetadata;
				clearStreamingPartialJson(block);
			} else {
				output.content.push(toolCall);
				resolvedContentIndex = output.content.length - 1;
			}
			endToolCall(toolCall, resolvedContentIndex);
			return;
		}

		if (item.type === "video_metadata_call") {
			const toolCall: ToolCall = {
				type: "toolCall",
				id: encodeResponsesToolCallId(item.call_id, item.id),
				name: "video_read",
				arguments: videoMetadataToolArgs(item),
				providerMetadata: videoMetadataCallMetadata(item),
			};
			let resolvedContentIndex = contentIndex;
			if (block?.type === "toolCall") {
				block.id = toolCall.id;
				block.arguments = toolCall.arguments;
				block.providerMetadata = toolCall.providerMetadata;
				clearStreamingPartialJson(block);
			} else {
				output.content.push(toolCall);
				resolvedContentIndex = output.content.length - 1;
			}
			endToolCall(toolCall, resolvedContentIndex);
			return;
		}

		if (item.type === "video_read_call") {
			const toolCall: ToolCall = {
				type: "toolCall",
				id: encodeResponsesToolCallId(item.call_id, item.id),
				name: "video_read",
				arguments: videoReadToolArgs(item),
				providerMetadata: videoReadCallMetadata(item),
			};
			let resolvedContentIndex = contentIndex;
			if (block?.type === "toolCall") {
				block.id = toolCall.id;
				block.arguments = toolCall.arguments;
				block.providerMetadata = toolCall.providerMetadata;
				clearStreamingPartialJson(block);
			} else {
				output.content.push(toolCall);
				resolvedContentIndex = output.content.length - 1;
			}
			endToolCall(toolCall, resolvedContentIndex);
			return;
		}

		if (item.type === "custom_tool_call") {
			const partial = block?.type === "toolCall" ? block[kStreamingPartialJson] : undefined;
			const rawInput = partial && partial.length > 0 ? partial : (item.input ?? "");
			const format = this.tools?.find(tool => (tool.customWireName ?? tool.name) === item.name)?.customFormat;
			const input = format ? customToolInput(format, rawInput) : rawInput;
			const toolCall: ToolCall = {
				type: "toolCall",
				id: encodeResponsesToolCallId(item.call_id, item.id),
				name: item.name,
				arguments: { input },
				customWireName: item.name,
				...(item.namespace ? { namespace: item.namespace } : {}),
			};
			if (block?.type === "toolCall") {
				block.arguments = { input };
				if (item.namespace) block.namespace = item.namespace;
				clearStreamingPartialJson(block);
			}
			endToolCall(toolCall, contentIndex);
			return;
		}
	}

	#handleResponseCompleted(rawEvent: Record<string, unknown>): void {
		const { runtime, model, output } = this;
		runtime.sawTerminalEvent = true;
		const rawResponse = rawEvent.response;
		const response = rawResponse && typeof rawResponse === "object" ? rawResponse : undefined;
		const responseId = response && "id" in response && typeof response.id === "string" ? response.id : undefined;
		const usage = response && "usage" in response ? parseCodexResponseUsage(response.usage) : undefined;
		const serviceTier = response && "service_tier" in response ? parseServiceTier(response.service_tier) : undefined;
		const status = response && "status" in response ? parseCodexResponseStatus(response.status) : undefined;
		const endTurn = response && "end_turn" in response ? response.end_turn : undefined;

		populateResponsesUsageFromResponse(output, usage);
		if (response && "input_transformations" in response) {
			recordResponsesInputTransformations(output, response.input_transformations);
		}
		recordCodexTurnUsageDiagnostics(runtime.websocketState, usage, output.usage);
		if (responseId) {
			output.responseId = responseId;
		}

		const incompleteDetails =
			response &&
			"incomplete_details" in response &&
			response.incomplete_details &&
			typeof response.incomplete_details === "object"
				? response.incomplete_details
				: undefined;
		const incompleteReason =
			incompleteDetails && "reason" in incompleteDetails ? incompleteDetails.reason : undefined;
		// Steering stopped the response at an output boundary: every item is
		// complete and the server continues from it, so it chains and ends like a
		// completed response.
		const steered = status === "incomplete" && incompleteReason === "steered";
		runtime.interrupted = steered;
		if (steered) logger.debug("Codex response stopped for steering", { responseId });

		const state = runtime.websocketState;
		if (state) {
			if (runtime.transport !== "websocket") {
				// SSE turns never chain (previous_response_id is websocket-only on this
				// endpoint); a completed SSE turn also invalidates any websocket append
				// baseline, which no longer matches the transcript.
				resetCodexWebSocketAppendState(state);
			} else {
				// requestBodyForState is already a private copy and is not mutated after
				// the request, so the append baseline takes ownership of it.
				state.lastRequest = runtime.requestBodyForState;
				const nativeOutputItems = runtime.finalizeNativeOutputItems();
				const replayableResponseItems = sanitizeOpenAIResponsesAssistantHistoryItemsForReplay(
					cloneJsonTree(nativeOutputItems),
					{
						supportsImageDetailOriginal: model.compat.supportsImageDetailOriginal,
						keepItemStatus: true,
						codexReplay: true,
					},
				);
				if (responseId && replayableResponseItems && replayableResponseItems.length === nativeOutputItems.length) {
					state.lastResponseId = responseId;
					const internal = usesCodexOpenAIProvider(model);
					state.lastResponseItems = replayableResponseItems.map(item =>
						projectCodexReplayItem(item, internal, this.requestContext.responsesLite, model.input),
					);
					state.canAppend = rawEvent.type === "response.done" || rawEvent.type === "response.completed" || steered;
				} else {
					// No response id, or replay sanitization dropped an item the server
					// still holds. Sanitization is 1:1-or-fewer, so either case makes the
					// append baseline untrustworthy; next turn must replay in full.
					resetCodexWebSocketAppendState(state);
				}
			}
		}

		const shouldPromoteIncompleteToolUse =
			status === "incomplete" &&
			incompleteReason === "max_output_tokens" &&
			hasExecutableIncompleteResponsesToolCalls(output);
		finalizePendingResponsesToolCalls(output);

		calculateCost(model, output.usage, output.timestamp);
		output.serviceTier = applyCodexServiceTierPricing(
			model,
			output.usage,
			serviceTier,
			runtime.requestBodyForState.service_tier,
		);
		output.stopReason = mapOpenAIResponsesStopReason(steered ? "completed" : status);
		promoteResponsesToolUseStopReason(
			output,
			endTurn === true ? true : endTurn === false ? false : undefined,
			shouldPromoteIncompleteToolUse,
		);
	}

	/**
	 * The native turn lane dropped the response with its socket: stop steering
	 * this session. Only share the refusal with other sessions when this attempt
	 * submitted a steer, not when a chained create encountered a busy lane.
	 */
	#stopSteeringOnNativeLaneRejection(error: unknown, steered: boolean): void {
		const state = this.runtime.websocketState;
		if (
			!state ||
			!(error instanceof CodexProviderStreamError) ||
			error.code !== AIError.CODEX_NATIVE_LANE_STEER_REJECTED_CODE
		) {
			return;
		}
		state.steeringUnsupported = true;
		if (steered) unsupportedSteeringLanes.set(this.#steeringLaneKey, true);
		state.connection?.close("native-lane-steer-rejected");
		state.connection = undefined;
		resetCodexWebSocketAppendState(state);
	}

	async #recoverStreamError(error: unknown): Promise<boolean> {
		if (codexAudioFailure(error)) return false;
		if (
			error instanceof CodexSteerCommitError &&
			this.runtime.websocketState &&
			this.output.content.length === 0 &&
			!this.options?.signal?.aborted
		) {
			// No successor is coming: send this request explicitly, steering
			// input included as ordinary history.
			await this.#reopenWebSocketStream(this.runtime.websocketState);
			return true;
		}
		if (await this.#tryDropRejectedAccessPrograms(error)) {
			return true;
		}
		if (await this.#tryRecoverDegenerateToolCall(error)) {
			return true;
		}
		if (await this.#tryReconnectWebSocketOnConnectionLimit(error)) {
			return true;
		}
		if (await this.#tryRecoverNativeTurnLaneRejection(error)) {
			return true;
		}
		if (await this.#tryRecoverPreviousResponseNotFound(error)) {
			return true;
		}
		if (await this.#tryReplayWebsocketFailureOverSse(error)) {
			return true;
		}
		if (await this.#tryRetryProviderError(error)) {
			return true;
		}
		return false;
	}

	/**
	 * Recover from a degenerate tool-call input loop ({@link CodexDegenerateToolCallError}):
	 * whitespace-only deltas or a repeating block of lines. The interrupted call has
	 * no usable input, so drop the partial turn and replay the request from
	 * scratch — bounded by {@link CODEX_DEGENERATE_TOOL_CALL_RETRY_LIMIT}. Sampling
	 * nondeterminism usually breaks the loop on a fresh attempt; once the budget is
	 * exhausted the original error is surfaced (now without the junk tool call
	 * polluting the message). Replay is refused once any visible content was already
	 * delivered to the consumer — a finished tool call (`canSafelyReplayWebsocketOverSse`),
	 * or any streamed text/commentary block still in `output.content` after the degenerate
	 * tool call is dropped — because replaying re-emits already-streamed deltas.
	 */
	async #tryRecoverDegenerateToolCall(error: unknown): Promise<boolean> {
		if (!(error instanceof CodexDegenerateToolCallError)) {
			return false;
		}
		// Drop the half-built degenerate tool call whether or not we retry, so it
		// never reaches the caller's message.
		this.#dropTrailingDegenerateToolCall();
		if (
			this.runtime.degenerateToolCallRetries >= CODEX_DEGENERATE_TOOL_CALL_RETRY_LIMIT ||
			!this.runtime.canSafelyReplayWebsocketOverSse ||
			this.output.content.some(block => block.type !== "thinking") ||
			this.options?.signal?.aborted
		) {
			return false;
		}

		this.runtime.degenerateToolCallRetries += 1;
		const websocketState = this.requestContext.websocketState;
		if (websocketState) {
			resetCodexWebSocketAppendState(websocketState);
			websocketState.modelsEtag = undefined;
		}

		CODEX_DEBUG &&
			logger.debug("[codex] retrying codex turn after a degenerate tool-call input loop", {
				retry: this.runtime.degenerateToolCallRetries,
				retryBudget: CODEX_DEGENERATE_TOOL_CALL_RETRY_LIMIT,
				transport: this.runtime.transport,
			});

		this.runtime.resetAccumulators();
		this.runtime.sawTerminalEvent = false;
		this.runtime.toolInputGuard = undefined;
		resetOutputState(this.output);
		this.firstTokenTime = undefined;
		await scheduler.wait(CODEX_DEGENERATE_TOOL_CALL_RETRY_DELAY_MS * this.runtime.degenerateToolCallRetries, {
			signal: this.requestSetup.requestSignal,
		});

		if (this.runtime.transport === "websocket" && websocketState) {
			await this.#reopenWebSocketStream(websocketState);
			return true;
		}

		await this.#reopenSseStream(websocketState);
		return true;
	}

	/**
	 * Pop the half-built degenerate tool-call block (the one whose arguments were
	 * nothing but whitespace) off the output accumulator so it never surfaces in the
	 * caller's message. Any legitimate content produced before it is preserved.
	 */
	#dropTrailingDegenerateToolCall(): void {
		const { runtime, output } = this;
		const block = runtime.currentBlock;
		if (block && block.type === "toolCall" && output.content[output.content.length - 1] === block) {
			output.content.pop();
		}
		runtime.closeOpenItem(runtime.currentEntry);
	}

	/**
	 * Handles `websocket_connection_limit_reached` errors by closing the stale connection
	 * and opening a fresh websocket. If content has already been emitted to the caller,
	 * falls back to SSE replay (same as other WS failures) since we cannot safely
	 * continue a partial response on a new connection. If a tool call was already
	 * delivered (`canSafelyReplayWebsocketOverSse` is false), the error surfaces
	 * instead — replaying would re-emit the same tool calls.
	 */
	async #tryReconnectWebSocketOnConnectionLimit(error: unknown): Promise<boolean> {
		if (!(error instanceof CodexProviderStreamError) || error.code !== "websocket_connection_limit_reached") {
			return false;
		}
		const websocketState = this.requestContext.websocketState;
		if (!websocketState || this.runtime.transport !== "websocket" || this.options?.signal?.aborted) {
			return false;
		}

		// Close the stale connection so getOrCreateCodexWebSocketConnection creates a fresh one.
		websocketState.connection?.close("connection_limit");
		websocketState.connection = undefined;
		resetCodexWebSocketAppendState(websocketState);
		if (this.options?.maxHttpAttempts === 1) {
			recordCodexWebSocketFailure(websocketState, true);
			return false;
		}

		if (this.output.content.length > 0 && !this.runtime.canSafelyReplayWebsocketOverSse) {
			// A toolcall_end already reached the consumer; a full replay would emit
			// the same tool calls a second time. Let the error surface instead.
			return false;
		}

		CODEX_DEBUG &&
			logger.debug("[codex] codex websocket connection limit reached, reconnecting", {
				hadContent: this.output.content.length > 0,
				retry: this.runtime.websocketStreamRetries,
			});

		if (this.output.content.length > 0) {
			// Content already emitted to the caller — cannot safely continue on a new WS.
			// Reset and replay the full request over SSE.
			this.runtime.resetAccumulators();
			resetOutputState(this.output);
			this.firstTokenTime = undefined;
			recordCodexWebSocketFailure(websocketState, true);
			await this.#reopenSseStream(websocketState);
			return true;
		}

		// No content emitted yet — clear accumulator state from the failed attempt
		// (blockless native items can exist even with empty content) and reconnect
		// over websocket, bounded by the shared retry budget: an account-scoped
		// limit can reject every fresh connection, and an unbounded loop would
		// hammer the endpoint with zero backoff.
		this.runtime.resetAccumulators();
		this.firstTokenTime = undefined;
		if (this.runtime.websocketStreamRetries >= CODEX_WEBSOCKET_RETRY_BUDGET) {
			recordCodexWebSocketFailure(websocketState, true);
			await this.#reopenSseStream(websocketState);
			return true;
		}
		this.runtime.websocketStreamRetries += 1;
		await scheduler.wait(CODEX_WEBSOCKET_RETRY_DELAY_MS * Math.max(1, this.runtime.websocketStreamRetries), {
			signal: this.requestSetup.requestSignal,
		});
		await this.#reopenWebSocketStream(websocketState);
		return true;
	}

	/**
	 * Replay the request without `access_programs` after the backend rejected the
	 * requested cyber program (see `openai-codex/access-programs.ts`). A
	 * rejection arrives before any output, so the replay is always safe.
	 */
	async #tryDropRejectedAccessPrograms(error: unknown): Promise<boolean> {
		if (
			hasVisibleAssistantContent(this.output) ||
			this.options?.signal?.aborted ||
			!dropRejectedCodexAccessPrograms(
				this.requestContext.transformedBody,
				this.model,
				this.requestContext.accountId,
				error,
			)
		) {
			return false;
		}
		await this.#replayRebuiltRequest();
		return true;
	}

	/** Discard the failed attempt and send the (rebuilt) request again on the same transport. */
	async #replayRebuiltRequest(): Promise<void> {
		this.#closeOpenBlocksForReplay();
		const websocketState = this.requestContext.websocketState;
		if (websocketState) resetCodexWebSocketAppendState(websocketState);
		this.runtime.resetAccumulators();
		this.runtime.sawTerminalEvent = false;
		resetOutputState(this.output);
		this.firstTokenTime = undefined;
		if (this.runtime.transport === "websocket" && websocketState) {
			await this.#reopenWebSocketStream(websocketState);
		} else {
			await this.#reopenSseStream(websocketState);
		}
	}

	/**
	 * Recover when Codex's experimental native turn lane refuses a stateful frame
	 * because the previous native turn has not released the lane
	 * (`unsupported_native_inflight_message`). The provider's own remedy is to
	 * start an independent turn, so drop the append baseline AND the sticky
	 * `x-codex-turn-state` token and replay the full transcript. Keeping the token
	 * — as the stale-chain recovery deliberately does — would re-enter the same
	 * lane and be rejected again.
	 */
	async #tryRecoverNativeTurnLaneRejection(error: unknown): Promise<boolean> {
		const websocketState = this.requestContext.websocketState;
		if (
			!(error instanceof CodexProviderStreamError) ||
			error.code !== "unsupported_native_inflight_message" ||
			!websocketState ||
			this.runtime.transport !== "websocket" ||
			this.output.content.length > 0 ||
			this.options?.signal?.aborted ||
			this.runtime.providerRetryAttempt >= CODEX_MAX_RETRIES
		) {
			return false;
		}

		this.runtime.providerRetryAttempt += 1;
		resetCodexWebSocketAppendState(websocketState);
		this.requestContext.turnState.value = undefined;
		this.runtime.resetAccumulators();
		this.runtime.sawTerminalEvent = false;
		resetOutputState(this.output);
		this.firstTokenTime = undefined;

		CODEX_DEBUG &&
			logger.debug("[codex] codex native turn lane busy; retrying as an independent turn", {
				retry: this.runtime.providerRetryAttempt,
			});
		await this.#reopenWebSocketStream(websocketState);
		return true;
	}
	async #tryRecoverPreviousResponseNotFound(error: unknown): Promise<boolean> {
		const websocketState = this.requestContext.websocketState;
		if (
			!isCodexStalePreviousResponseError(error) ||
			!websocketState ||
			this.output.content.length > 0 ||
			this.options?.signal?.aborted ||
			this.runtime.providerRetryAttempt >= CODEX_MAX_RETRIES
		) {
			return false;
		}
		if (this.runtime.transport !== "websocket") {
			// SSE never sends previous_response_id; let other recovery handle it.
			return false;
		}

		this.runtime.providerRetryAttempt += 1;
		resetCodexWebSocketAppendState(websocketState);
		websocketState.modelsEtag = undefined;
		this.runtime.resetAccumulators();
		this.runtime.sawTerminalEvent = false;
		resetOutputState(this.output);
		this.firstTokenTime = undefined;

		CODEX_DEBUG &&
			logger.debug("[codex] codex previous_response_id expired; retrying with full context", {
				retry: this.runtime.providerRetryAttempt,
			});
		await this.#reopenWebSocketStream(websocketState);
		return true;
	}

	async #tryReplayWebsocketFailureOverSse(error: unknown): Promise<boolean> {
		const websocketState = this.requestContext.websocketState;
		const canReplay =
			this.runtime.transport === "websocket" &&
			websocketState &&
			isCodexWebSocketRetryableStreamError(error) &&
			this.runtime.canSafelyReplayWebsocketOverSse &&
			!this.runtime.sawTerminalEvent &&
			!this.options?.signal?.aborted;
		if (!canReplay) return false;

		const state = websocketState;
		if (error instanceof CodexWebSocketBusyError) {
			// Another request claimed the shared socket first. The socket is fine and
			// belongs to that request: send this one over SSE without closing it or
			// disabling websockets for the session.
			this.runtime.resetAccumulators();
			resetOutputState(this.output);
			this.firstTokenTime = undefined;
			await this.#reopenSseStream(state);
			return true;
		}
		if (this.options?.maxHttpAttempts === 1) {
			// The next session attempt may use SSE, but never resend this turn here.
			recordCodexWebSocketFailure(state, true);
			return false;
		}
		const streamError = toError(error);
		const replayingBufferedOutputOverSse = this.output.content.length > 0;
		const fatalWebSocketMessage = streamError.message.toLowerCase();
		const isFatal = CODEX_WEBSOCKET_FATAL_PATTERNS.some(pattern =>
			fatalWebSocketMessage.includes(pattern.toLowerCase()),
		);
		const activateFallback =
			replayingBufferedOutputOverSse ||
			isFatal ||
			this.runtime.websocketStreamRetries >= CODEX_WEBSOCKET_RETRY_BUDGET;
		recordCodexWebSocketFailure(state, activateFallback);
		CODEX_DEBUG &&
			logger.debug("[codex] codex websocket stream fallback", {
				error: streamError.message,
				retry: this.runtime.websocketStreamRetries,
				retryBudget: CODEX_WEBSOCKET_RETRY_BUDGET,
				activated: activateFallback,
				fatal: isFatal,
				replayedBufferedOutput: replayingBufferedOutputOverSse,
			});

		if (!activateFallback) {
			this.runtime.websocketStreamRetries += 1;
			// Full re-send on a fresh socket: clear accumulator state from the failed
			// attempt. Content is empty here, but blockless native items (e.g.
			// web_search_call) may already have accumulated.
			this.runtime.resetAccumulators();
			this.firstTokenTime = undefined;
			await scheduler.wait(CODEX_WEBSOCKET_RETRY_DELAY_MS * Math.max(1, this.runtime.websocketStreamRetries), {
				signal: this.requestSetup.requestSignal,
			});
			await this.#reopenWebSocketStream(state);
			return true;
		}

		this.runtime.resetAccumulators();
		resetOutputState(this.output);
		this.firstTokenTime = undefined;

		await this.#reopenSseStream(state);
		return true;
	}

	/**
	 * Emit balancing `*_end` events for every block that opened (pushed a
	 * `*_start`) but never committed visible content, so a retry that resets
	 * `output` and replays cannot leave the consumer with an orphaned
	 * `text_start`/`thinking_start` from the abandoned attempt. Only reachable
	 * blocks are empty text/reasoning ones — a committed tool/text block blocks
	 * the retry upstream.
	 */
	#closeOpenBlocksForReplay(): void {
		const { runtime, output, stream } = this;
		const open = new Set<CodexOpenItem>(runtime.openItems.values());
		for (const entry of runtime.openItemsByOutputIndex.values()) open.add(entry);
		if (runtime.currentEntry) open.add(runtime.currentEntry);
		for (const entry of open) {
			const block = entry.block;
			if (block?.type === "thinking") {
				stream.push({
					type: "thinking_end",
					contentIndex: entry.contentIndex,
					content: block.thinking,
					partial: output,
				});
			} else if (block?.type === "text") {
				stream.push({ type: "text_end", contentIndex: entry.contentIndex, content: block.text, partial: output });
			}
		}
	}

	async #tryRetryProviderError(error: unknown): Promise<boolean> {
		if (this.options?.maxHttpAttempts === 1) return false;
		const retryable =
			error instanceof CodexProviderStreamError ? error.retryable : AIError.isProviderRetryableError(error);
		// A leading `response.output_item.added` opens an empty block and emits only
		// a `*_start` before any delta; that is replay-safe. But once any text or
		// thinking delta has streamed — including a whitespace-only
		// `output_text.delta`, which still reaches consumers as `text_delta` — or a
		// visible tool/image block exists, replaying would duplicate/reorder those
		// already-delivered events, so treat the attempt as committed. Emptiness is
		// measured by the streamed block length (whitespace counts), not by visible
		// final content.
		const streamedContent = this.output.content.some(
			block =>
				(block.type === "text" && block.text.length > 0) ||
				(block.type === "thinking" && block.thinking.length > 0),
		);
		if (
			!retryable ||
			hasVisibleAssistantContent(this.output) ||
			streamedContent ||
			!this.runtime.canSafelyReplayWebsocketOverSse ||
			this.runtime.providerRetryAttempt >= CODEX_MAX_RETRIES ||
			this.options?.signal?.aborted
		) {
			return false;
		}

		// A leading `output_item.added` already pushed a `*_start` for the (empty)
		// open block; balance it with the matching end before the reset+replay so
		// consumers never see an orphaned start from the abandoned attempt.
		this.#closeOpenBlocksForReplay();
		this.runtime.providerRetryAttempt += 1;
		const websocketState = this.requestContext.websocketState;
		if (websocketState) {
			resetCodexWebSocketAppendState(websocketState);
			websocketState.modelsEtag = undefined;
		}

		CODEX_DEBUG &&
			logger.debug("[codex] retrying codex provider stream error", {
				error: error instanceof Error ? error.message : String(error),
				retry: this.runtime.providerRetryAttempt,
				retryBudget: CODEX_MAX_RETRIES,
				transport: this.runtime.transport,
			});

		this.runtime.resetAccumulators();
		this.runtime.sawTerminalEvent = false;
		resetOutputState(this.output);
		this.firstTokenTime = undefined;
		if (this.requestSetup.requestAbortController.signal.aborted) {
			this.requestSetup = createRequestSetup(this.options);
		}
		await scheduler.wait(CODEX_RETRY_DELAY_MS * this.runtime.providerRetryAttempt, {
			signal: this.requestSetup.requestSignal,
		});

		if (this.runtime.transport === "websocket" && websocketState) {
			await this.#reopenWebSocketStream(websocketState);
			return true;
		}

		await this.#reopenSseStream(websocketState);
		return true;
	}

	async #reopenWebSocketStream(state: CodexWebSocketSessionState): Promise<void> {
		try {
			const next = await openCodexWebSocketTransport(
				this.model,
				this.options,
				this.requestContext,
				this.requestSetup,
				state,
				this.runtime.websocketStreamRetries,
			);
			this.runtime.eventStream = next.eventStream;
			this.runtime.requestBodyForState = next.requestBodyForState;
			this.runtime.transport = next.transport;
			state.lastTransport = next.transport;
		} catch (error) {
			if (!(error instanceof CodexWebSocketTransportError)) throw error;
			// Reopen failed at the websocket layer (handshake refused, connect timeout, etc.).
			// Activate fallback so subsequent turns use SSE, and replay this turn over SSE
			// instead of surfacing a raw transport error to the caller. A socket busy
			// with another request is not a failure and stays untouched.
			if (!(error instanceof CodexWebSocketBusyError)) recordCodexWebSocketFailure(state, true);
			CODEX_DEBUG &&
				logger.debug("[codex] codex websocket reopen failed, falling back to SSE", {
					error: error.message,
					retry: this.runtime.websocketStreamRetries,
				});
			await this.#reopenSseStream(state);
		}
	}

	async #reopenSseStream(state: CodexWebSocketSessionState | undefined): Promise<void> {
		const next = await openCodexSseTransport(this.model, this.requestContext, this.requestSetup, this.options, state);
		this.runtime.eventStream = next.eventStream;
		this.runtime.requestBodyForState = next.requestBodyForState;
		this.runtime.transport = next.transport;
		if (state) {
			state.lastTransport = next.transport;
		}
	}

	finalize(completion: CodexStreamCompletion): AssistantMessage {
		const { output } = this;
		if (this.options?.signal?.aborted) {
			throw new AIError.AbortError();
		}
		if (output.stopReason === "aborted" || output.stopReason === "error") {
			throw new CodexProviderStreamError("Codex response failed", false);
		}

		const payload = createOpenAIResponsesHistoryPayload(
			this.model.provider,
			this.runtime.finalizeNativeOutputItems(),
		);
		if (this.requestContext.effortRecord) payload.codexEffort = this.requestContext.effortRecord;
		if (this.runtime.interrupted) payload.codexInterrupted = true;
		else if (this.requestContext.matchedMail) payload.codexConsumedMail = this.requestContext.matchedMail;
		output.providerPayload = payload;
		output.duration = performance.now() - this.startTime;
		if (completion.firstTokenTime) {
			output.ttft = completion.firstTokenTime - this.startTime;
		}
		return output;
	}
}

export const streamCodexCompatibleResponses: StreamFunction<"codex-compatible-responses"> = (
	model: Model<"codex-compatible-responses">,
	context: Context,
	options?: OpenAICodexResponsesOptions,
): AssistantMessageEventStream => {
	const stream = new AssistantMessageEventStream();

	(async () => {
		const startTime = performance.now();
		const output: AssistantMessage = {
			role: "assistant",
			content: [],
			api: "codex-compatible-responses",
			provider: model.provider,
			model: model.id,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: Date.now(),
		};
		const requestSetup = createRequestSetup(options);
		let processingContext: CodexStreamProcessor | undefined;
		let requestContext: CodexRequestContext | undefined;
		let lease: CodexRequestLease | undefined;

		try {
			if (model.resolveHeaders) {
				model = await withResolvedHeaders(model, options?.signal);
			}
			if (model.maxRequests && options) lease = await acquireCodexRequest(model, options);
			requestContext = await buildCodexRequestContext(model, context, options, lease);
			if (requestContext.requestMetadata) output.codexTurnId = requestContext.requestMetadata.turnId;
			let recovery: CodexAudioRecovery | undefined;
			for (;;) {
				try {
					const initialTransport = await openInitialCodexEventStream(model, options, requestSetup, requestContext);
					if (options?.cursorRole === "fork" && lease) await lease.commit();
					const runtime = new CodexStreamRuntime({
						...initialTransport,
						websocketState: requestContext.websocketState,
					});
					if (requestContext.websocketState)
						requestContext.websocketState.lastTransport = initialTransport.transport;
					const started = processingContext !== undefined;
					processingContext = new CodexStreamProcessor({
						runtime,
						model,
						output,
						stream,
						options,
						requestSetup,
						requestContext,
						startTime,
						tools: context.tools,
					});
					const completion = await processingContext.process(started);
					processingContext.firstTokenTime = completion.firstTokenTime;
					const message = processingContext.finalize(completion);
					if (lease) await lease.commit();
					requestContext.commitLivePrefix?.();
					stream.push({ type: "done", reason: message.stopReason as "stop" | "length" | "toolUse", message });
					stream.end();
					break;
				} catch (error) {
					const kind = codexAudioFailure(error);
					const input = requestContext.transformedBody.input;
					if (
						!kind ||
						!input ||
						requestContext.audioReplayBlocked ||
						requestContext.partialOutput ||
						processingContext?.sawOutputItem ||
						output.content.length ||
						requestSetup.requestSignal.aborted
					)
						throw error;
					recovery ??= new CodexAudioRecovery();
					const edit = recovery.reject(input, kind, context);
					if (!edit) throw error;
					if (options?.cursorRole !== "fork" && !options?.codexCompaction) {
						await recordCodexRejectedAudio(
							options?.providerSessionState,
							options?.sessionId,
							model.provider,
							input,
							[edit],
						);
					}
					if (edit.reason === "recording" || requestSetup.requestSignal.aborted) throw error;
					if (requestContext.websocketState) {
						resetCodexWebSocketAppendState(requestContext.websocketState);
						requestContext.websocketState.modelsEtag = undefined;
					}
					requestContext.transformedBody = {
						...requestContext.transformedBody,
						input: projectCodexRejectedAudio(input, [edit]),
					};
					resetOutputState(output);
				}
			}
		} catch (error) {
			if (processingContext?.sawOutputItem || requestContext?.partialOutput) output.codexPartialOutput = true;
			const failureContext =
				processingContext ??
				({
					model,
					output,
					options,
					requestContext: requestContext ?? {
						apiKey: "",
						accountId: "",
						baseUrl: model.baseUrl || CODEX_COMPATIBLE_BASE_URL,
						url: "",
						requestHeaders: {},
						turnState: {},
						responsesLite: options?.responsesLite === true,
						transformedBody: { model: model.id },
						rawRequestDump: {
							provider: model.provider,
							api: output.api,
							model: model.id,
							method: "POST",
							url: "",
							body: { model: model.id },
						},
					},
					startTime,
				} satisfies CodexStreamFailureContext);
			try {
				const failure = await handleCodexStreamFailure(failureContext, error);
				stream.push({ type: "error", reason: failure.stopReason as "error" | "aborted", error: failure });
			} catch (failureError) {
				// Last resort — the failure handler itself threw (exotic error object or
				// request-dump formatting). Never leave the stream un-ended.
				logger.error("Codex stream failure handler threw", {
					error: failureError instanceof Error ? failureError.message : String(failureError),
				});
				output.stopReason = "error";
				output.errorMessage ??= error instanceof Error ? error.message : String(error);
				stream.push({ type: "error", reason: "error", error: output });
			}
			stream.end();
		} finally {
			lease?.release();
			requestContext?.closeCursor?.();
		}
	})();

	return stream;
};

function codexWebSocketFrame(body: RequestBody, responsesLite: boolean, turnState: CodexTurnStateCell): RequestBody {
	const metadata = { ...body.client_metadata };
	if (responsesLite) metadata[CODEX_WS_RESPONSES_LITE_CLIENT_METADATA_KEY] = "true";
	if (turnState.value) metadata[X_CODEX_TURN_STATE_HEADER] = turnState.value;
	metadata["x-codex-ws-stream-request-start-ms"] = String(Date.now());
	return { type: "response.create", ...body, client_metadata: metadata };
}

type CodexPrewarmOptions = Pick<
	OpenAICodexResponsesOptions,
	| "reasoning"
	| "reasoningSummary"
	| "disableReasoning"
	| "forceReasoningOff"
	| "textVerbosity"
	| "promptCacheKey"
	| "promptCache"
	| "include"
	| "codexAccessPrograms"
	| "providerOptions"
	| "oauthIdentity"
	| "apiKey"
	| "headers"
	| "sessionId"
	| "cacheAffinitySessionId"
	| "parentSessionId"
	| "cacheRetention"
	| "signal"
	| "preferWebsockets"
	| "providerSessionState"
	| "responsesLite"
	| "serviceTier"
> & {
	/** Retain upgrade headers for the first turn's response observer. */
	captureResponseHeaders?: boolean;
	/** Only the stable prefix is eligible for speculative transmission. */
	prefix?: Pick<Context, "systemPrompt" | "tools" | "outputSchema" | "outputSchemaStrict">;
};

/** Warm a fresh session with a non-generating request. A concurrent first turn waits for its anchor. */
export async function prewarmOpenAICodexResponses(
	model: Model<"codex-compatible-responses">,
	options?: CodexPrewarmOptions,
): Promise<void> {
	// The first real call owns the durable generation and its connection, including on resume.
	if (model.maxRequests) return;
	const apiKey = options?.apiKey || getEnvApiKey(model.provider) || "";
	if (!apiKey) return;
	const accountId = codexBackendAccount(model, apiKey, options?.oauthIdentity?.accountId);
	const baseUrl = model.baseUrl || CODEX_COMPATIBLE_BASE_URL;
	const url = resolveCodexResponsesUrl(baseUrl);
	const transportSessionId = normalizeOpenAIPromptCacheKey(options?.sessionId);
	const providerSessionState = getCodexProviderSessionState(options?.providerSessionState);
	const responsesLite = resolveCodexResponsesLite(options?.responsesLite, model);
	const sessionKey = getCodexWebSocketSessionKey(transportSessionId, model, accountId, apiKey, baseUrl, responsesLite);
	const publicSessionKey = transportSessionId ? `${baseUrl}:${model.id}:${transportSessionId}` : undefined;
	if (publicSessionKey && sessionKey) {
		providerSessionState?.webSocketPublicToPrivate.set(publicSessionKey, sessionKey);
	}
	if (!sessionKey || !transportSessionId || !providerSessionState) return;
	const state = getCodexWebSocketSessionState(sessionKey, transportSessionId, providerSessionState);
	if (!shouldUseCodexWebSocket(model, state, options?.preferWebsockets)) return;
	if (state.prewarm) return raceWithSignal(state.prewarm, options?.signal);
	if (state.lastTransport || state.connection?.isBusy() || state.connection?.isOpen()) return;
	const metadataSession = getOrCreateCodexMetadataSessionState(transportSessionId, providerSessionState);
	const turnState = getOrCreateCodexTurnState(metadataSession, sessionKey);
	const deadline = AbortSignal.timeout(CODEX_WEBSOCKET_CONNECT_TIMEOUT_MS);
	const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
	const warm = async () => {
		if (model.resolveHeaders) model = await raceWithSignal(withResolvedHeaders(model, signal), signal);
		const { body, effort } = await buildCodexRequestBody(
			model,
			{
				systemPrompt: options?.prefix?.systemPrompt,
				tools: options?.prefix?.tools,
				outputSchema: options?.prefix?.outputSchema,
				outputSchemaStrict: options?.prefix?.outputSchemaStrict,
				messages: [],
			},
			{ ...options, responsesLite },
			getOpenAIPromptCacheKey(options),
			undefined,
			true,
		);
		applyCodexAccessPrograms(body, model, accountId, options?.codexAccessPrograms);
		applyCodexCountry(body, model, accountId, options?.providerOptions?.requestCountry);
		dropUnofferedServiceTier(body, model, accountId);
		applyCodexGatewayBody(body, model, url);
		const requestIdentity = createCodexRequestMetadata(metadataSession, "prewarm", {
			startNewTurn: false,
			internal: usesCodexOpenAIProvider(model),
			model: body.model,
			reasoningEffort: effort?.selected ?? body.reasoning?.effort,
			affinitySessionId: normalizeOpenAIPromptCacheKey(resolveCacheAffinitySessionId(options)),
		});
		body.client_metadata = requestIdentity.clientMetadata;
		const attestation = await raceWithSignal(getCodexAttestationHeader(accountId), signal);
		signal.throwIfAborted();
		if (providerSessionState.webSocketSessions.get(sessionKey) !== state) return;
		const headers = createCodexHeaders(
			mergeHeaders(model.headers, options?.headers),
			accountId,
			apiKey,
			url,
			transportSessionId,
			"websocket",
			turnState,
			responsesLite,
			requestIdentity,
			attestation,
			body,
		);
		const connection = await getOrCreateCodexWebSocketConnection(
			state,
			turnState,
			toWebSocketUrl(url),
			headers,
			model.provider,
			{ signal, captureResponseHeaders: options?.captureResponseHeaders },
		);
		const frame = codexWebSocketFrame(body, responsesLite, turnState);
		frame.generate = false;
		const events = connection.streamRequest({ send: withCodexRoutingFieldsFirst(frame, model.api) }, {}, signal);
		for await (const event of events) {
			if (isCodexHeaderMetadataEvent(event.type)) {
				updateCodexSessionMetadataFromHeaders(turnState, state, toWebSocketHeaders(event.headers));
			} else if (event.type === "response.completed" || event.type === "response.done") {
				const response = asRecord(event.response);
				if (response?.status !== undefined && response.status !== "completed") break;
				if (
					typeof response?.id !== "string" ||
					!response.id ||
					(Array.isArray(response.output) && response.output.length)
				)
					break;
				if (state.connection !== connection || !connection.isOpen()) return;
				state.lastRequest = body;
				state.lastResponseId = response.id;
				state.lastResponseItems = [];
				state.canAppend = true;
				state.prewarmed = true;
				return;
			} else if (event.type === "error" || event.type === "response.failed") {
				const failure = asRecord(event.error ?? asRecord(event.response)?.error);
				throw new CodexWebSocketTransportError(
					typeof failure?.message === "string" ? failure.message : "prewarm rejected",
				);
			} else if (event.type === "response.output_item.added" || event.type === "response.output_item.done") {
				break;
			}
		}
		throw new CodexWebSocketTransportError("non-generating prewarm did not return a completed, empty response");
	};
	state.prewarm = warm();
	try {
		await state.prewarm;
	} catch (error) {
		state.connection?.close("prewarm-failed");
		state.connection = undefined;
		resetCodexWebSocketAppendState(state);
		throw error;
	} finally {
		state.prewarm = undefined;
	}
}

function getCodexCredentialKey(accountId: string | undefined, apiKey: string): string {
	return accountId ? `account:${accountId}` : `token:${Bun.hash(apiKey).toString(36)}`;
}

function getCodexWebSocketSessionKey(
	normalizedSessionId: string | undefined,
	model: Model<"codex-compatible-responses">,
	accountId: string | undefined,
	apiKey: string,
	baseUrl: string,
	responsesLite: boolean,
): string | undefined {
	if (!normalizedSessionId) return undefined;
	const credentialKey = getCodexCredentialKey(accountId, apiKey);
	// Responses Lite is connection-scoped on the WebSocket upgrade, so lite and
	// non-lite turns must never share a pooled socket or append state.
	const liteSuffix = responsesLite ? ":lite" : "";
	return `${credentialKey}:${baseUrl}:${model.id}:${normalizedSessionId}${liteSuffix}`;
}

function getCodexWebSocketSessionState(
	sessionKey: string,
	sessionId: string,
	providerSessionState: CodexProviderSessionState,
): CodexWebSocketSessionState {
	const existing = providerSessionState.webSocketSessions.get(sessionKey);
	if (existing) return existing;
	const created: CodexWebSocketSessionState = {
		sessionId,
		disableWebsocket: false,
		canAppend: false,
		fallbackCount: 0,
		prewarmed: false,
		stats: {
			fullContextRequests: 0,
			deltaRequests: 0,
			lastInputItems: 0,
		},
	};
	providerSessionState.webSocketSessions.set(sessionKey, created);
	return created;
}

function recordCodexWebSocketFailure(state: CodexWebSocketSessionState, activateFallback: boolean): void {
	resetCodexWebSocketAppendState(state);
	// Never tear down a CONNECTING socket: it belongs to a concurrent caller's
	// in-flight handshake (prewarm/request race); closing it would reject that
	// caller with a fatal "websocket closed before open" and disable websockets
	// for the whole session.
	if (state.connection && !state.connection.isConnecting()) {
		state.connection.close("fallback");
		state.connection = undefined;
	}
	state.lastFallbackAt = Date.now();
	if (activateFallback && !state.disableWebsocket) {
		state.disableWebsocket = true;
		state.fallbackCount += 1;
	}
}

/**
 * WebSocket not selected for this request (e.g. the preference was switched off
 * mid-session): close an idle cached socket so it stops heartbeating and is
 * never reused against a transcript advanced over SSE.
 */
function releaseIdleCodexWebSocket(state: CodexWebSocketSessionState): void {
	const connection = state.connection;
	if (!connection || connection.isBusy()) return;
	connection.close("transport_not_selected");
	state.connection = undefined;
	resetCodexWebSocketAppendState(state);
}

function shouldUseCodexWebSocket(
	model: Model<"codex-compatible-responses">,
	state: CodexWebSocketSessionState | undefined,
	preferWebsockets?: boolean,
): boolean {
	return !!state && !state.disableWebsocket && codexGatewayWebSocketPreference(model, preferWebsockets) !== false;
}

function hashJson(value: unknown): string {
	const json = JSON.stringify(value);
	return String(Bun.hash(json === undefined ? "undefined" : json));
}

function parseCodexResponseStatus(value: unknown): ResponseStatus | undefined {
	switch (value) {
		case "completed":
		case "failed":
		case "in_progress":
		case "cancelled":
		case "queued":
		case "incomplete":
			return value;
		default:
			return undefined;
	}
}

function parseCodexResponseUsage(value: unknown): CodexResponseUsage | undefined {
	if (!value || typeof value !== "object") return undefined;
	const usage: CodexResponseUsage = {};
	let hasUsage = false;
	if ("input_tokens" in value && typeof value.input_tokens === "number") {
		usage.input_tokens = value.input_tokens;
		hasUsage = true;
	}
	if ("output_tokens" in value && typeof value.output_tokens === "number") {
		usage.output_tokens = value.output_tokens;
		hasUsage = true;
	}
	if ("total_tokens" in value && typeof value.total_tokens === "number") {
		usage.total_tokens = value.total_tokens;
		hasUsage = true;
	}
	if ("prompt_cache_hit_tokens" in value && typeof value.prompt_cache_hit_tokens === "number") {
		usage.prompt_cache_hit_tokens = value.prompt_cache_hit_tokens;
		hasUsage = true;
	}
	if (
		"input_tokens_details" in value &&
		value.input_tokens_details &&
		typeof value.input_tokens_details === "object"
	) {
		const details = value.input_tokens_details;
		const parsedDetails: NonNullable<CodexResponseUsage["input_tokens_details"]> = {};
		let hasDetails = false;
		if ("cached_tokens" in details && typeof details.cached_tokens === "number") {
			parsedDetails.cached_tokens = details.cached_tokens;
			hasDetails = true;
		}
		if ("cache_write_tokens" in details && typeof details.cache_write_tokens === "number") {
			parsedDetails.cache_write_tokens = details.cache_write_tokens;
			hasDetails = true;
		}
		const nestedCacheWriteDetails = parseCacheWriteTokensDetails(
			"cache_write_tokens_details" in details ? details.cache_write_tokens_details : undefined,
		);
		if (nestedCacheWriteDetails) {
			parsedDetails.cache_write_tokens_details = nestedCacheWriteDetails;
			hasDetails = true;
		}
		if ("orchestration_input_tokens" in details && typeof details.orchestration_input_tokens === "number") {
			parsedDetails.orchestration_input_tokens = details.orchestration_input_tokens;
			hasDetails = true;
		}
		if (
			"orchestration_input_cached_tokens" in details &&
			typeof details.orchestration_input_cached_tokens === "number"
		) {
			parsedDetails.orchestration_input_cached_tokens = details.orchestration_input_cached_tokens;
			hasDetails = true;
		}
		if (hasDetails) {
			usage.input_tokens_details = parsedDetails;
			hasUsage = true;
		}
	}
	if (
		"output_tokens_details" in value &&
		value.output_tokens_details &&
		typeof value.output_tokens_details === "object"
	) {
		const details = value.output_tokens_details;
		const parsedDetails: NonNullable<CodexResponseUsage["output_tokens_details"]> = {};
		let hasDetails = false;
		if ("reasoning_tokens" in details && typeof details.reasoning_tokens === "number") {
			parsedDetails.reasoning_tokens = details.reasoning_tokens;
			hasDetails = true;
		}
		if ("orchestration_output_tokens" in details && typeof details.orchestration_output_tokens === "number") {
			parsedDetails.orchestration_output_tokens = details.orchestration_output_tokens;
			hasDetails = true;
		}
		if (hasDetails) {
			usage.output_tokens_details = parsedDetails;
			hasUsage = true;
		}
	}
	const topLevelCacheWriteDetails = parseCacheWriteTokensDetails(
		"cache_write_tokens_details" in value ? value.cache_write_tokens_details : undefined,
	);
	if (topLevelCacheWriteDetails) {
		usage.cache_write_tokens_details = topLevelCacheWriteDetails;
		hasUsage = true;
	}
	return hasUsage ? usage : undefined;
}

function parseCacheWriteTokensDetails(value: unknown): ResponsesCacheWriteTtlDetails | undefined {
	if (!value || typeof value !== "object") return undefined;
	const details: ResponsesCacheWriteTtlDetails = {};
	let hasDetails = false;
	if ("ttl_30m_tokens" in value && typeof value.ttl_30m_tokens === "number") {
		details.ttl_30m_tokens = value.ttl_30m_tokens;
		hasDetails = true;
	}
	if ("ttl_12h_tokens" in value && typeof value.ttl_12h_tokens === "number") {
		details.ttl_12h_tokens = value.ttl_12h_tokens;
		hasDetails = true;
	}
	return hasDetails ? details : undefined;
}

function describeCodexInputItemType(item: unknown): string {
	if (item && typeof item === "object") {
		if ("type" in item && typeof item.type === "string") return item.type;
		if ("role" in item && typeof item.role === "string") return item.role;
	}
	return typeof item;
}

function createCodexOptionsHash(request: Record<string, unknown>): string {
	const options: Record<string, unknown> = {};
	for (const key in request) {
		if (key === "input" || key === "previous_response_id" || key === "type" || key === "client_metadata") {
			continue;
		}
		options[key] = request[key];
	}
	return hashJson(options);
}

function buildCodexTurnRequestDiagnostics(
	request: Record<string, unknown>,
	transport: CodexTransport,
	canAppendBeforeRequest: boolean,
): OpenAICodexTurnRequestDiagnostics {
	const input = request.input;
	const inputItems = Array.isArray(input) ? input : [];
	const inputItemTypes = inputItems.map(describeCodexInputItemType);
	const promptCacheKey = typeof request.prompt_cache_key === "string" ? request.prompt_cache_key : undefined;
	const toolsHash = request.tools === undefined ? undefined : hashJson(request.tools);
	return {
		transport,
		previousResponseIdPresent:
			typeof request.previous_response_id === "string" && request.previous_response_id.length > 0,
		inputItemCount: inputItems.length,
		inputItemTypes,
		...(inputItemTypes[0] ? { firstInputItemType: inputItemTypes[0] } : {}),
		inputJsonBytes: Buffer.byteLength(JSON.stringify(inputItems), "utf8"),
		...(promptCacheKey !== undefined ? { promptCacheKey } : {}),
		...(toolsHash !== undefined ? { toolsHash } : {}),
		optionsHash: createCodexOptionsHash(request),
		canAppendBeforeRequest,
	};
}

function recordCodexTurnRequestDiagnostics(
	state: CodexWebSocketSessionState | undefined,
	request: Record<string, unknown>,
	transport: CodexTransport,
	canAppendBeforeRequest: boolean,
): void {
	if (!state) return;
	const input = request.input;
	state.stats.lastInputItems = Array.isArray(input) ? input.length : 0;
	const previousResponseId =
		typeof request.previous_response_id === "string" ? request.previous_response_id : undefined;
	if (previousResponseId && previousResponseId.length > 0) {
		state.stats.deltaRequests += 1;
		state.stats.lastDeltaInputItems = state.stats.lastInputItems;
		state.stats.lastPreviousResponseId = previousResponseId;
	} else {
		state.stats.fullContextRequests += 1;
		state.stats.lastDeltaInputItems = undefined;
		state.stats.lastPreviousResponseId = undefined;
	}
	// Measured at send time: the request object may be reused or mutated by an
	// `onPayload` hook afterwards, and retaining it would pin the transcript.
	state.stats.lastTurn = {
		request: buildCodexTurnRequestDiagnostics(request, transport, canAppendBeforeRequest),
	};
	CODEX_DEBUG && logger.debug("[codex] codex turn request diagnostics", { diagnostics: state.stats.lastTurn.request });
}

function recordCodexTurnUsageDiagnostics(
	state: CodexWebSocketSessionState | undefined,
	rawUsage: CodexResponseUsage | undefined,
	displayedUsage: Usage,
): void {
	if (!state?.stats.lastTurn || !rawUsage) return;
	const details = rawUsage.input_tokens_details;
	const outputDetails = rawUsage.output_tokens_details;
	const rawInputTokens = rawUsage.input_tokens ?? 0;
	const rawCachedTokens = details?.cached_tokens ?? rawUsage.prompt_cache_hit_tokens ?? 0;
	const usageDiagnostics: OpenAICodexTurnUsageDiagnostics = {
		rawInputTokens,
		rawCachedTokens,
		rawUncachedTokens: Math.max(0, rawInputTokens - rawCachedTokens),
		rawOutputTokens: rawUsage.output_tokens ?? 0,
		...(typeof rawUsage.total_tokens === "number" ? { rawTotalTokens: rawUsage.total_tokens } : {}),
		...(typeof details?.orchestration_input_tokens === "number"
			? { rawOrchestrationInputTokens: details.orchestration_input_tokens }
			: {}),
		...(typeof details?.orchestration_input_cached_tokens === "number"
			? { rawOrchestrationCachedTokens: details.orchestration_input_cached_tokens }
			: {}),
		...(typeof outputDetails?.orchestration_output_tokens === "number"
			? { rawOrchestrationOutputTokens: outputDetails.orchestration_output_tokens }
			: {}),
		displayedInputTokens: displayedUsage.input,
		displayedOutputTokens: displayedUsage.output,
		displayedCacheReadTokens: displayedUsage.cacheRead,
		displayedCacheWriteTokens: displayedUsage.cacheWrite,
		displayedTotalTokens: displayedUsage.totalTokens,
		displayedOrchestrationInputTokens: displayedUsage.orchestration?.input ?? 0,
		displayedOrchestrationCacheReadTokens: displayedUsage.orchestration?.cacheRead ?? 0,
		displayedOrchestrationOutputTokens: displayedUsage.orchestration?.output ?? 0,
	};
	state.stats.lastTurn = {
		...state.stats.lastTurn,
		usage: usageDiagnostics,
	};
	CODEX_DEBUG && logger.debug("[codex] codex turn diagnostics", { diagnostics: state.stats.lastTurn });
}

/** An exact replay is a valid empty delta. Only WebSocket frames can reference the prior response. */
function buildCodexChainedRequestBody(
	requestBody: RequestBody,
	state: CodexWebSocketSessionState | undefined,
): RequestBody {
	const appendInput = state?.canAppend
		? buildCodexCompatibleDeltaInput(state.lastRequest, state.lastResponseItems, requestBody)
		: null;
	if (appendInput !== null && state?.lastResponseId) {
		return { ...requestBody, previous_response_id: state.lastResponseId, input: appendInput };
	}
	if (state?.canAppend) {
		// Chaining was eligible but the prefix/options check failed: history
		// mutated or options changed — break the chain.
		CODEX_DEBUG &&
			logger.debug("[codex] codex append reset", {
				hadModelsEtagHeader: Boolean(state.modelsEtag),
			});
		resetCodexWebSocketAppendState(state);
		state.modelsEtag = undefined;
	}
	return requestBody;
}

function headersToRecord(headers: Headers): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [key, value] of headers.entries()) {
		result[key] = value;
	}
	return result;
}

interface CodexWebSocketRequestTimeouts {
	idleTimeoutMs?: number;
	firstEventTimeoutMs?: number;
}

/** What {@link CodexWebSocketConnection.streamRequest} puts on the wire before reading a response. */
type CodexWebSocketExchange =
	| { send: Record<string, unknown> }
	/** Read the successor the server creates from accepted steering; nothing is sent. */
	| { attachSteerIds: readonly string[] };

interface CodexSteerWaiter {
	previousResponseId: string;
	resolve: (ack: CodexSteerAck) => void;
	reject: (error: Error) => void;
}

interface CodexWebSocketConnectionOptions {
	captureResponseHeaders?: boolean;
	onHandshakeHeaders?: (headers: Headers) => void;
	proxy?: string;
}

/** Codex steering and legacy error boundary around the shared physical channel. */
class CodexWebSocketConnection {
	#channel: ResponsesWebSocketConnection;
	#headers: Record<string, string>;
	#pendingRequests = 0;
	#handshakeObserved = false;
	#steerWaiters: CodexSteerWaiter[] = [];
	#acceptedSteers = new Set<string>();
	#failedSteers = new Set<string>();
	#attachSteerIds?: ReadonlySet<string>;

	constructor(url: string, headers: Record<string, string>, options: CodexWebSocketConnectionOptions) {
		this.#headers = headers;
		this.#channel = new ResponsesWebSocketConnection({
			url,
			headers,
			proxy: options.proxy,
			connectTimeoutMs: CODEX_WEBSOCKET_CONNECT_TIMEOUT_MS,
			maxIdleReuseMs: CODEX_WEBSOCKET_MAX_IDLE_REUSE_MS,
			messageQueueCapacity: CODEX_WEBSOCKET_MESSAGE_QUEUE_CAPACITY,
			heartbeat: {
				intervalMs: CODEX_WEBSOCKET_PING_INTERVAL_MS,
				pongTimeoutMs: CODEX_WEBSOCKET_PONG_TIMEOUT_MS,
			},
			inspectUpgradeResponse: options.captureResponseHeaders,
			onHandshakeHeaders: options.onHandshakeHeaders,
			controlFrames: {
				consume: frame => {
					if (typeof frame.type === "string" && frame.type.startsWith("response.steer.")) {
						return this.#handleSteerEvent(frame) ?? true;
					}
					// The native lane refuses the submission and ends the response.
					if (frame.type === "error" && frame.code === AIError.CODEX_NATIVE_LANE_STEER_REJECTED_CODE) {
						this.#refuseSteerWaiters(frame.code, typeof frame.message === "string" ? frame.message : undefined);
					}
					return false;
				},
				closed: error => {
					if (error instanceof ResponsesWebSocketTransportError) {
						const reason = error.reason;
						if (
							reason === "aborted" ||
							reason === "ping-failed" ||
							reason === "pong-timeout" ||
							reason === "queue-overflow"
						) {
							this.#rejectSteerWaiters(`websocket closed (${reason})`);
							return;
						}
					}
					this.#rejectSteerWaiters(error.message);
				},
			},
		});
	}

	isOpen(): boolean {
		return this.#channel.isOpen();
	}

	isConnecting(): boolean {
		return this.#channel.isConnecting();
	}

	/** True while a handshake is in flight or a request owns or has reserved this socket. */
	isBusy(): boolean {
		return this.isReserved() || this.#channel.isConnecting();
	}

	hasActiveRequest(): boolean {
		return this.#channel.hasActiveRequest();
	}

	/** True while a request stream owns this socket or a request has reserved it. */
	isReserved(): boolean {
		return this.#channel.hasActiveRequest() || this.#pendingRequests > 0;
	}

	/**
	 * Reserve the socket for a request that selected it but has not started
	 * streaming yet (e.g. while `onPayload` runs). The reservation only keeps
	 * prewarm and route-change reconnects off the socket; concurrent turns still
	 * race for it, and the first to start streaming wins (the other falls back to
	 * SSE). Pass the returned release to {@link streamRequest}, which drops the
	 * reservation once it owns the socket; callers that never iterate that stream
	 * MUST call the release themselves, or the socket stays reserved until
	 * {@link close}.
	 */
	reserveForRequest(): () => void {
		this.#pendingRequests += 1;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.#pendingRequests = Math.max(0, this.#pendingRequests - 1);
		};
	}

	isHealthyForReuse(): boolean {
		return this.#channel.isHealthyForReuse();
	}

	matchesAuth(headers: Record<string, string>): boolean {
		return this.#headers.authorization === headers.authorization;
	}

	matchesRoute(headers: Record<string, string>, canAppend: boolean): boolean {
		// A tier change can wait for a full replay. The cache route is fixed at handshake.
		return (
			this.#headers["user-agent"] === headers["user-agent"] &&
			this.#headers[OPENAI_HEADERS.ORIGINATOR] === headers[OPENAI_HEADERS.ORIGINATOR] &&
			this.#headers[OPENAI_HEADERS.VERSION] === headers[OPENAI_HEADERS.VERSION] &&
			this.#headers[OPENAI_HEADERS.CODEX_BETA_FEATURES] === headers[OPENAI_HEADERS.CODEX_BETA_FEATURES] &&
			this.#headers["x-codex-exclude"] === headers["x-codex-exclude"] &&
			this.#headers["x-codex-exclude-stream-fields"] === headers["x-codex-exclude-stream-fields"] &&
			this.#headers["x-codex-guardian"] === headers["x-codex-guardian"] &&
			this.#headers[OPENAI_HEADERS.ACCOUNT_ID] === headers[OPENAI_HEADERS.ACCOUNT_ID] &&
			this.#headers["openai-organization"] === headers["openai-organization"] &&
			this.#headers["openai-project"] === headers["openai-project"] &&
			this.#headers[OPENAI_HEADERS.SESSION_ID] === headers[OPENAI_HEADERS.SESSION_ID] &&
			(canAppend || this.#headers[OPENAI_HEADERS.ROUTING_HINT] === headers[OPENAI_HEADERS.ROUTING_HINT])
		);
	}

	close(reason = "done"): void {
		this.#pendingRequests = 0;
		this.#channel.close(reason);
	}

	async connect(signal?: AbortSignal): Promise<void> {
		logger.time(this.#channel.isConnecting() ? "codexWs:awaitSharedHandshake" : "codexWs:awaitTcpHandshake");
		try {
			await this.#channel.connect(signal);
		} catch (error) {
			throw translateCodexWebSocketError(error);
		}
	}

	/** Report the physical upgrade once, including for connections opened during prewarm. */
	notifyHandshake(
		onResponse: StreamOptions["onResponse"],
		model: Model<"codex-compatible-responses">,
	): void | Promise<void> {
		if (!onResponse || this.#handshakeObserved) return;
		this.#handshakeObserved = true;
		const headers = this.#channel.handshakeHeaders;
		return onResponse(
			{
				status: 101,
				headers: headers ? headersToRecord(headers) : {},
				requestId: headers?.get("x-request-id"),
				metadata: { transport: "websocket", phase: "handshake" },
			},
			model,
		);
	}

	async *streamRequest(
		exchange: CodexWebSocketExchange,
		timeouts: CodexWebSocketRequestTimeouts,
		signal?: AbortSignal,
		onSseEvent?: (event: RawSseEvent) => void,
		onOwned?: () => void,
		releaseReservation?: () => void,
	): AsyncGenerator<Record<string, unknown>> {
		releaseReservation?.();
		let owned = false;
		try {
			yield* this.#channel.streamRequest(
				"send" in exchange ? exchange : { receive: true },
				timeouts,
				signal,
				onSseEvent,
				() => {
					owned = true;
					onOwned?.();
					if ("attachSteerIds" in exchange) {
						this.#attachSteerIds = new Set(exchange.attachSteerIds);
						if (this.hasFailedSteer(exchange.attachSteerIds)) {
							throw new CodexSteerCommitError("accepted steering was not committed to a successor response");
						}
					}
				},
			);
		} catch (error) {
			CODEX_DEBUG &&
				logger.debug("[codex] codex websocket transport failure", {
					error: error instanceof Error ? error.message : String(error),
				});
			throw translateCodexWebSocketError(error);
		} finally {
			if (owned) this.#attachSteerIds = undefined;
		}
	}

	/** Submit steering on the current socket, even between response readers. */
	steer(previousResponseId: string, input: InputItem[]): Promise<CodexSteerAck> {
		if (!this.#channel.isOpen()) {
			return Promise.reject(new CodexWebSocketTransportError("websocket connection is unavailable"));
		}
		const { promise, resolve, reject } = Promise.withResolvers<CodexSteerAck>();
		const waiter: CodexSteerWaiter = { previousResponseId, resolve, reject };
		this.#steerWaiters.push(waiter);
		try {
			this.#channel.sendControl({ type: "response.steer", previous_response_id: previousResponseId, input });
		} catch (error) {
			const index = this.#steerWaiters.indexOf(waiter);
			if (index >= 0) this.#steerWaiters.splice(index, 1);
			reject(translateCodexWebSocketError(error));
		}
		return promise;
	}

	hasFailedSteer(ids: readonly string[]): boolean {
		return ids.some(id => this.#failedSteers.has(id));
	}

	#handleSteerEvent(event: Record<string, unknown>): Error | undefined {
		const steer = asRecord(event.steer);
		const id = typeof steer?.id === "string" ? steer.id : undefined;
		const previousResponseId = typeof steer?.previous_response_id === "string" ? steer.previous_response_id : "";
		if (event.type === "response.steer.accepted") {
			if (!id) return;
			this.#acceptedSteers.add(id);
			this.#takeSteerWaiter(previousResponseId)?.resolve({ accepted: true, id });
			return;
		}
		if (event.type === "response.steer.failed") {
			const error = asRecord(event.error);
			const code = typeof error?.code === "string" ? error.code : undefined;
			const message = typeof error?.message === "string" ? error.message : undefined;
			if (id && this.#acceptedSteers.has(id)) {
				this.#failedSteers.add(id);
				if (this.#attachSteerIds?.has(id)) {
					return new CodexSteerCommitError(`steering ${id} was not committed: ${code ?? message ?? "unknown"}`);
				}
				return;
			}
			this.#takeSteerWaiter(previousResponseId)?.resolve({ accepted: false, code, message });
			return;
		}
		CODEX_DEBUG && logger.debug("[codex] codex steering event", { type: event.type, id, previousResponseId });
	}

	#takeSteerWaiter(previousResponseId: string): CodexSteerWaiter | undefined {
		const index = this.#steerWaiters.findIndex(waiter => waiter.previousResponseId === previousResponseId);
		return index < 0 ? undefined : this.#steerWaiters.splice(index, 1)[0];
	}

	#refuseSteerWaiters(code: string, message: string | undefined): void {
		const waiters = this.#steerWaiters;
		this.#steerWaiters = [];
		for (const waiter of waiters) waiter.resolve({ accepted: false, code, message });
	}

	#rejectSteerWaiters(reason: string): void {
		const waiters = this.#steerWaiters;
		this.#steerWaiters = [];
		for (const waiter of waiters) waiter.reject(new CodexWebSocketTransportError(reason));
	}
}

function translateCodexWebSocketError(error: unknown): unknown {
	if (!(error instanceof ResponsesWebSocketTransportError)) return error;
	if (error.reason === "busy") return new CodexWebSocketBusyError(error.message, { cause: error });
	// Inspecting the upgrade must not turn a definite rejection into repeated handshakes.
	const message = error.reason === "upgrade" ? `websocket error: ${error.message}` : error.message;
	return new CodexWebSocketTransportError(message, { cause: error.cause ?? error });
}

async function getOrCreateCodexWebSocketConnection(
	state: CodexWebSocketSessionState,
	turnState: CodexTurnStateCell,
	url: string,
	headers: Headers,
	provider: string,
	options: { signal?: AbortSignal; captureResponseHeaders?: boolean },
): Promise<CodexWebSocketConnection> {
	const proxy = getProxyForUrl(provider, new URL(url));
	const headerRecord = headersToRecord(headers);
	// Join an in-flight handshake instead of tearing it down: closing a
	// CONNECTING socket rejects the concurrent caller (prewarm racing the first
	// request) with a fatal "websocket closed before open", which would disable
	// websockets for the entire session.
	// Bounded re-join: a fresh handshake may have been started by yet another
	// caller while we awaited the previous one.
	for (let joinAttempt = 0; joinAttempt < 3; joinAttempt += 1) {
		const pending = state.connection;
		if (!pending || pending.isOpen() || !pending.isConnecting()) break;
		try {
			await pending.connect();
		} catch {
			// The handshake owner surfaces its own failure; re-evaluate below
			// (state.connection may have been replaced or cleared).
		}
	}
	if (state.connection?.hasActiveRequest()) {
		throw new CodexWebSocketBusyError("websocket request already in progress");
	}
	if (state.connection?.isOpen()) {
		if (!state.connection.matchesAuth(headerRecord)) {
			state.connection.close("token-refresh");
			resetCodexWebSocketAppendState(state);
		} else if (!state.connection.matchesRoute(headerRecord, state.canAppend === true)) {
			if (state.connection.isReserved()) throw new CodexWebSocketBusyError("websocket reserved for another route");
			state.connection.close("routing-change");
			resetCodexWebSocketAppendState(state);
		} else if (state.connection.isHealthyForReuse()) {
			logger.time("codexWs:reuseOpenSocket");
			return state.connection;
		} else {
			// Open in readyState but no inbound traffic recently — likely server-
			// evicted (issue #1450). Force a fresh handshake instead of writing
			// `response.create` into a half-open buffer and waiting out the
			// first-event timeout. Drop append state because the new socket
			// won't carry the prior `previous_response_id` context.
			CODEX_DEBUG && logger.debug("[codex] codex websocket reuse rejected by health check", {});
			state.connection.close("stale-reuse");
			resetCodexWebSocketAppendState(state);
		}
	}
	state.connection?.close("reconnect");
	resetCodexWebSocketAppendState(state);
	logger.time("codexWs:newSocket");
	state.connection = new CodexWebSocketConnection(url, headerRecord, {
		onHandshakeHeaders: handshakeHeaders => {
			updateCodexSessionMetadataFromHeaders(turnState, state, handshakeHeaders);
		},
		captureResponseHeaders: options.captureResponseHeaders,
		proxy,
	});
	await state.connection.connect(options.signal);
	return state.connection;
}

async function openCodexSseEventStream(
	url: string,
	requestHeaders: Record<string, string> | undefined,
	accountId: string | undefined,
	apiKey: string,
	sessionId: string | undefined,
	body: RequestBody,
	state: CodexWebSocketSessionState | undefined,
	turnState: CodexTurnStateCell,
	responsesLite: boolean,
	requestMetadata: CodexRequestMetadata | undefined,
	signal: AbortSignal | undefined,
	firstEventTimeoutMs: number | undefined,
	codexSseMaxAttempts: number | undefined,
	onSseEvent?: OpenAICodexResponsesOptions["onSseEvent"],
	fetchOverride?: FetchImpl,
	onResponse?: (response: Response) => Promise<void>,
	onRetry?: (retry: FetchRetry) => void,
): Promise<AsyncGenerator<Record<string, unknown>>> {
	const headers = createCodexHeaders(
		requestHeaders,
		accountId,
		apiKey,
		url,
		sessionId,
		"sse",
		turnState,
		responsesLite,
		requestMetadata,
		await getCodexAttestationHeader(accountId),
		body,
	);
	// `wrapCodexSseStream` arms the iterator-level idle watchdog only after this
	// fetch resolves. Each transport attempt needs its own pre-response timer:
	// the retry loop's base signal remains reserved for caller cancellation, so
	// an internal timeout stays retryable while an explicit abort fails fast.
	let clearPreResponseTimeout: (() => void) | undefined;
	const fetchAttempt: FetchImpl = async (input, init) => {
		let response: Response | undefined;
		try {
			response = await (fetchOverride ?? fetch)(input, init);
			return response;
		} finally {
			// A successful streaming body is governed by the iterator-level idle
			// watchdog, so disarm the pre-response guard the instant headers arrive.
			// Keep it armed for a non-2xx response: the error body is still
			// consumed under this deadline — by fetchWithRetry's
			// retry-status inspection and by CodexApiError.fromResponse — otherwise a
			// server that sends headers then stalls the body hangs the turn past every
			// configured first-event/idle deadline (issue #12664).
			if (!response || response.ok) {
				clearPreResponseTimeout?.();
				clearPreResponseTimeout = undefined;
			}
		}
	};
	CODEX_DEBUG &&
		logger.debug("[codex] codex request", {
			url,
			model: body.model,
			headers: redactHeaders(headers),
			sentTurnStateHeader: headers.has(X_CODEX_TURN_STATE_HEADER),
			sentModelsEtagHeader: headers.has(X_MODELS_ETAG_HEADER),
		});

	const prepared = await prepareCodexHttpBody(
		headers,
		JSON.stringify(withCodexRoutingFieldsFirst(body, "codex-compatible-responses")),
		accountId,
	);
	let response: Response;
	try {
		response = await fetchWithRetry(url, {
			method: "POST",
			// Bun adds Connection: keep-alive by default; codex-rs omits this hop-by-hop header.
			keepalive: false,
			...prepared,
			signal,
			onRetry,
			prepareInit: () => {
				// A retried non-2xx attempt leaves its guard armed for the retry-status
				// body read; disarm it before arming the next attempt's guard.
				clearPreResponseTimeout?.();
				const watchdog = armPreResponseTimeout(signal, firstEventTimeoutMs);
				clearPreResponseTimeout = watchdog.clear;
				return { signal: watchdog.signal };
			},
			maxAttempts: resolveCodexSseMaxAttempts(codexSseMaxAttempts),
			defaultDelayMs: attempt => CODEX_RETRY_DELAY_MS * (attempt + 1),
			maxDelayMs: CODEX_RATE_LIMIT_BUDGET_MS,
			fetch: fetchAttempt,
			timeout: false,
		});
	} catch (error) {
		clearPreResponseTimeout?.();
		// Transport rejection after the retry budget: name the host and the cause
		// instead of surfacing the runtime's bare `getaddrinfo …` text.
		throw AIError.networkFailureError(error, url);
	}
	CODEX_DEBUG &&
		logger.debug("[codex] codex response", {
			url: response.url,
			status: response.status,
			statusText: response.statusText,
			contentType: response.headers.get("content-type") || null,
			cfRay: response.headers.get("cf-ray") || null,
		});
	if (!response.ok) {
		// The pre-response guard is still armed for a non-2xx response; keep it live
		// across the error-body read so a stalled body is bounded, then disarm once
		// the read settles (issue #12664).
		try {
			const error = await CodexApiError.fromResponse(response);
			if (response.status === 400 && error.info.raw && error.info.code?.includes("audio")) {
				throw markCodexAudioFailure(error, JSON.parse(error.info.raw), response.status);
			}
			if (response.status === 404) markCodexAudioFailure(error, error.info, response.status);
			throw error;
		} finally {
			clearPreResponseTimeout?.();
		}
	}
	updateCodexSessionMetadataFromHeaders(turnState, state, response.headers);
	if (!response.body) {
		throw new CodexProviderStreamError("No response body", false);
	}
	if (onResponse) await onResponse(response);
	// Attach the observer only when a diagnostic listener exists: any observer
	// turns on per-line raw capture in `readSseJson`.
	return readSseJson<Record<string, unknown>>(
		response.body,
		signal,
		onSseEvent ? event => onSseEvent(rawSseEvent(event), undefined) : undefined,
	);
}

function createCodexHeaders(
	initHeaders: Record<string, string> | undefined,
	accountId: string | undefined,
	accessToken: string,
	endpoint: string,
	sessionId?: string,
	transport: CodexTransport = "sse",
	turnState?: CodexTurnStateCell,
	responsesLite = false,
	requestMetadata?: CodexCompatibilityIdentity,
	attestation?: string,
	routedRequest?: Pick<RequestBody, "model" | "service_tier">,
): Headers {
	const headers = new Headers(initHeaders ?? {});
	const configuredRoutingHint = headers.get(OPENAI_HEADERS.ROUTING_HINT);
	headers.delete("x-api-key");
	headers.delete(OPENAI_HEADERS.ACCOUNT_ID);
	if (accessToken === NO_AUTH_SENTINEL) headers.delete("Authorization");
	else headers.set("Authorization", `Bearer ${accessToken}`);
	applyCodexRequestHeaders(headers, {
		accessToken: requestMetadata?.internal ? accessToken : "",
		accountId,
		attestation,
		sessionId,
		affinitySessionId: requestMetadata?.affinitySessionId,
		routing: routedRequest ? { model: routedRequest.model, serviceTier: routedRequest.service_tier } : undefined,
		responsesLite: transport === "sse" && responsesLite,
	});
	// codex-rs sends `OpenAI-Beta` only on the WebSocket handshake; HTTP carries none.
	headers.delete(OPENAI_HEADERS.BETA);
	if (transport === "websocket") {
		headers.set(OPENAI_HEADERS.BETA, OPENAI_HEADER_VALUES.BETA_RESPONSES_WEBSOCKETS_V2);
	}
	if (requestMetadata) {
		applyCodexCompatibilityHeaders(headers, requestMetadata);
	} else {
		headers.delete(OPENAI_HEADERS.THREAD_ID);
		headers.delete(OPENAI_HEADERS.WINDOW_ID);
		headers.delete(OPENAI_HEADERS.TURN_METADATA);
	}
	if (transport === "sse" && turnState?.value) {
		headers.set(X_CODEX_TURN_STATE_HEADER, turnState.value);
	} else {
		headers.delete(X_CODEX_TURN_STATE_HEADER);
	}
	headers.delete(X_MODELS_ETAG_HEADER);
	applyCodexClientHeaders(
		headers,
		endpoint,
		requestMetadata?.installationId,
		requestMetadata?.internal === true,
		configuredRoutingHint,
	);
	if (transport === "sse") {
		headers.set("accept", "text/event-stream");
		headers.set("accept-encoding", "zstd,gzip");
		headers.set("content-type", "application/json");
	} else {
		headers.delete("accept");
		headers.delete("content-type");
	}
	return headers;
}

function redactHeaders(headers: Headers): Record<string, string> {
	const redacted: Record<string, string> = {};
	for (const [key, value] of headers.entries()) {
		const lower = key.toLowerCase();
		if (lower === "authorization") {
			redacted[key] = "Bearer [redacted]";
			continue;
		}
		if (
			lower.includes("account") ||
			lower.includes("session") ||
			lower.includes("conversation") ||
			lower.includes("thread") ||
			lower.includes("window") ||
			lower.includes("installation") ||
			lower.startsWith("x-codex-turn") ||
			lower === "x-client-request-id" ||
			lower === "cookie"
		) {
			redacted[key] = "[redacted]";
			continue;
		}
		redacted[key] = value;
	}
	return redacted;
}

function convertMessages(
	model: Model<"codex-compatible-responses">,
	context: Context,
	compatible: CodexInputContext = createCodexInputContext(model),
	effort?: CodexEffortHistory,
	mail?: CodexSamplingSource["mail"],
): ResponseInput {
	const messages: ResponseInput = [];
	compatible.historyStartedAt ??= context.messages[0]?.timestamp;
	if (compatible.internal) compatible.turns = new CodexItemTurns();

	const transformedMessages = transformMessages(context.messages, model, normalizeForeignCodexToolCallId);
	// gpt-5.x reject raw Harmony control-token spellings anywhere in replayed
	// input, including the model's own tool-call arguments (#6913).
	const escapeControlTokens = isHarmonyDialectModel(model);
	let msgIndex = 0;
	// Track call_ids that originated as custom tool calls so paired tool-result
	// messages can be replayed as `custom_tool_call_output` rather than
	// `function_call_output` (OpenAI rejects mismatched pairs).
	const resultKinds = new CodexResultKinds();
	const customCallIds = new Set<string>();
	const knownCallIds = new Set<string>();
	const computerCallIds = new Set<string>();
	const videoCallIds: ResponsesVideoCallIds = { metadata: new Set<string>(), read: new Set<string>() };
	const pendingToolResultMedia: ResponseInputContent[] = [];
	let mediaStartedAt: number | undefined;
	const flushPendingToolResultMedia = (): void => {
		if (pendingToolResultMedia.length === 0) return;
		messages.push(
			codexInputMessage(
				compatible,
				"user",
				pendingToolResultMedia.splice(0),
				`tool-media:${msgIndex}`,
				false,
				mediaStartedAt,
			),
		);
		mediaStartedAt = undefined;
	};
	/** Records the tool-call ids replayed native history items carry, so rebuilt calls and outputs pair with them. */
	const recordReplayCallIds = (items: ResponseInput): void => {
		for (const item of items) {
			if (item.type === "custom_tool_call") {
				customCallIds.add(item.call_id);
			}
			if (item.type === "computer_call") {
				computerCallIds.add(item.call_id);
				knownCallIds.add(item.call_id);
			}
			if (item.type === "local_shell_call" && "call_id" in item && typeof item.call_id === "string") {
				knownCallIds.add(item.call_id);
			}
			if (item.type === "video_metadata_call") {
				videoCallIds.metadata.add(item.call_id);
				knownCallIds.add(item.call_id);
			}
			if (item.type === "video_read_call") {
				videoCallIds.read.add(item.call_id);
				knownCallIds.add(item.call_id);
			}
			if ((item.type === "function_call" || item.type === "custom_tool_call") && item.call_id) {
				knownCallIds.add(item.call_id);
			}
		}
	};

	for (const msg of transformedMessages) {
		if (msg.role !== "toolResult") flushPendingToolResultMedia();
		effort?.replay(msg, model, messages);
		if (msg.role === "user" || msg.role === "developer") {
			if (msg.role === "user" && msg.codexDialogue && msg.attribution === "agent") {
				const key = reserveCodexHistoryPosition(compatible, msg);
				messages.push(
					codexInputMessage(
						compatible,
						"user",
						normalizeInputMessageContent(model, msg.codexDialogue.user),
						key,
						false,
						msg.timestamp,
					),
				);
				messages.push({
					type: "message",
					id: codexPrefixId("msg", compatible.threadId, msg.codexDialogue.assistant),
					role: "assistant",
					status: "completed",
					content: [{ type: "output_text", text: msg.codexDialogue.assistant, annotations: [] }],
				});
				msgIndex++;
				continue;
			}
			const providerPayload = "providerPayload" in msg ? msg.providerPayload : undefined;
			const historyItems = getOpenAIResponsesHistoryItems(providerPayload, model.provider) as
				| Array<ResponseInput[number]>
				| undefined;
			if (historyItems) {
				reserveCodexHistoryPosition(compatible, msg);
				const redactedHistoryItems = redactSensitiveInObject(historyItems).result as Array<ResponseInput[number]>;
				const sanitizedHistoryItems = dropMalformedOpenAIResponsesToolCalls(redactedHistoryItems);
				const clampedHistoryItems = clampOpenAIResponsesImageDetailForReplay(
					sanitizedHistoryItems,
					model.compat.supportsImageDetailOriginal,
				);
				const replayItems =
					model.supportsComputerUse === true
						? clampedHistoryItems
						: unrollCodexComputerItems(clampedHistoryItems, model.compat.supportsImageDetailOriginal);
				recordReplayCallIds(replayItems);
				messages.push(...(escapeControlTokens ? escapeReplayedControlTokens(replayItems) : replayItems));
				msgIndex += 1;
				continue;
			}

			const normalizedContent = normalizeInputMessageContent(model, msg.content);
			if (normalizedContent.length === 0) continue;
			const item = codexHistoryMessage(compatible, msg, normalizedContent);
			if (msg.role === "user" && msg.codexMail) mail?.bind(msg.codexMail.id, item);
			messages.push(item);
			msgIndex += 1;
			continue;
		}

		if (msg.role === "assistant") {
			const assistantMsg = msg as AssistantMessage;
			compatible.turns?.finish(assistantMsg.codexTurnId);
			// Native items are model-bound (reasoning carries encrypted content
			// minted by the producing model); after a mid-session model switch fall
			// back to block re-encode, which strips foreign signatures.
			const providerPayload =
				assistantMsg.api === model.api && assistantMsg.model === model.id
					? getOpenAIResponsesHistoryPayload(assistantMsg.providerPayload, model.provider, assistantMsg.provider)
					: undefined;
			const historyItems = providerPayload?.items as Array<Record<string, unknown>> | undefined;
			let suppressHiddenEmptyFallback = false;
			if (historyItems) {
				// Calls and messages keep their output `status`, as codex-rs replays them: GPT-6.2 drops every
				// reasoning item after a call replayed without it (`prefix_mismatch`).
				const sanitizedHistoryItems = sanitizeOpenAIResponsesAssistantHistoryItemsForReplay(historyItems, {
					supportsImageDetailOriginal: model.compat.supportsImageDetailOriginal,
					keepItemStatus: true,
					codexReplay: true,
				});
				if (sanitizedHistoryItems) {
					const rawReplayItems =
						model.supportsComputerUse === true
							? sanitizedHistoryItems
							: unrollCodexComputerItems(sanitizedHistoryItems, model.compat.supportsImageDetailOriginal);
					const missingCalls = pickUnrecordedResponsesToolCalls(assistantMsg, historyItems, true);
					if (missingCalls.length > 0) {
						const rebuilt = convertResponsesAssistantMessage(
							{ ...assistantMsg, content: missingCalls },
							model,
							msgIndex,
							knownCallIds,
							false,
							customCallIds,
							false,
							true,
							undefined,
							computerCallIds,
							false,
							false,
							undefined,
							videoCallIds,
						);
						rawReplayItems.push(...rebuilt);
					}
					const replayItems = escapeControlTokens ? escapeReplayedControlTokens(rawReplayItems) : rawReplayItems;
					if (compatible.internal && providerPayload?.dt) stampCodexAssistantItems(replayItems, assistantMsg);
					if (!providerPayload?.dt) {
						resultKinds.reset();
						knownCallIds.clear();
						customCallIds.clear();
					}
					recordReplayCallIds(replayItems);
					if (providerPayload?.dt) {
						messages.push(...replayItems);
					} else {
						messages.splice(0, messages.length, ...replayItems);
					}
					msgIndex += 1;
					continue;
				}
				suppressHiddenEmptyFallback = true;
			}

			const replayAssistant =
				model.supportsComputerUse === true ? assistantMsg : unrollCodexComputerAssistantMessage(assistantMsg);
			const convertedOutputItems = convertResponsesAssistantMessage(
				replayAssistant,
				model,
				msgIndex,
				knownCallIds,
				!suppressHiddenEmptyFallback,
				customCallIds,
				false,
				true,
				undefined,
				computerCallIds,
				false,
				false,
				undefined,
				videoCallIds,
			);
			const outputItems = suppressHiddenEmptyFallback
				? sanitizeOpenAIResponsesAssistantFallbackItemsForReplay(convertedOutputItems)
				: convertedOutputItems;
			if (outputItems.length > 0) {
				if (compatible.internal) stampCodexAssistantItems(outputItems, assistantMsg);
				messages.push(...(escapeControlTokens ? escapeReplayedControlTokens(outputItems) : outputItems));
			}
			msgIndex += 1;
			continue;
		}

		if (msg.role === "toolResult") {
			const index = messages.length;
			appendResponsesToolResultMessages(
				messages,
				model.supportsComputerUse === true ? msg : unrollCodexComputerToolResult(msg),
				model,
				false,
				model.compat.supportsImageDetailOriginal,
				knownCallIds,
				customCallIds.size && resultKinds.isCustom(messages, msg, codexSdkCallId(msg.toolCallId, knownCallIds))
					? customCallIds
					: undefined,
				true,
				computerCallIds,
				videoCallIds,
				pendingToolResultMedia,
			);
			if (messages[index]) stampCodexResult(compatible, messages[index], msg);
			if (pendingToolResultMedia.length) mediaStartedAt ??= msg.timestamp;
		}

		msgIndex += 1;
	}
	flushPendingToolResultMedia();
	effort?.finish(messages);
	return messages;
}

function normalizeInputMessageContent(
	model: Model<"codex-compatible-responses">,
	content: UserMessage["content"],
): ResponseInputContent[] {
	// gpt-5.x codex rejects reserved Harmony control-token spellings in input
	// data; escape the transport copy of untrusted user text so ordinary docs or
	// grep results cannot poison the session (#6913). History is left untouched.
	const escapeControlTokens = isHarmonyDialectModel(model);
	if (typeof content === "string") {
		if (!content || content.trim() === "") return [];
		const text = content.toWellFormed();
		return [{ type: "input_text", text: escapeControlTokens ? escapeHarmonyControlTokens(text) : text }];
	}

	return (
		convertResponsesInputContent(
			content,
			model.input.includes("image"),
			model.compat.supportsImageDetailOriginal,
			escapeControlTokens,
			model.input.includes("audio"),
			modelSupportsVideoRead(model),
			true,
			true,
		) ?? []
	);
}

/** @internal Exported for tests. */
export { convertMessages as convertCodexResponsesMessages };

type CodexToolPayload =
	| { type: "computer"; name?: never }
	| { type: "video_read"; execution: "client" | "server"; name?: never }
	| {
			type: "function";
			name: string;
			description: string;
			parameters: Record<string, unknown>;
			strict?: boolean;
	  }
	| {
			type: "custom";
			name: string;
			description: string;
			format: { type: "grammar"; syntax: "lark" | "regex"; definition: string };
	  };

/** @internal Exported for tests. */
export function convertOpenAICodexResponsesTools(
	tools: Tool[],
	model: Model<"codex-compatible-responses">,
	includeVideoRead = false,
): CodexToolPayload[] {
	const allowFreeform = model.applyPatchToolType === "freeform";
	const payloads: CodexToolPayload[] = [];
	let emittedVideoRead = false;
	for (const tool of tools) {
		if (tool.native?.type === "video_read") {
			if (modelSupportsVideoRead(model) && includeVideoRead && !emittedVideoRead) {
				emittedVideoRead = true;
				payloads.push({ type: "video_read", execution: tool.native.execution });
			}
			continue;
		}
		// Subscription models default to the function fallback. Explicit metadata
		// remains authoritative for future Codex endpoints that implement GA computer use.
		if (tool.native?.type === "computer" && model.supportsComputerUse === true) {
			payloads.push({ type: "computer" });
			continue;
		}
		if (allowFreeform && tool.customFormat) {
			payloads.push({
				type: "custom",
				name: tool.customWireName ?? tool.name,
				description: tool.description || "",
				format: {
					type: "grammar",
					syntax: tool.customFormat.syntax,
					definition: wireGrammarDefinition(tool.customFormat),
				},
			});
			continue;
		}
		const strict = !!(!NO_STRICT && tool.strict);
		const baseParameters = sanitizeSchemaForOpenAIResponses(toolWireSchema(tool), { repairArrayItems: true });
		const { schema: parameters, strict: effectiveStrict } = adaptSchemaForStrict(baseParameters, strict);
		payloads.push({
			type: "function",
			name: tool.name,
			description: tool.description || "",
			parameters,
			...(effectiveStrict ? { strict: true } : !NO_STRICT && tool.strict === false ? { strict: false } : {}),
		});
	}
	return payloads;
}

export class CodexWebSocketTransportError extends Error {
	constructor(detail: string, options?: ErrorOptions) {
		super(`${CODEX_WEBSOCKET_TRANSPORT_ERROR_PREFIX}: ${detail}`, options);
		this.name = "CodexWebSocketTransportError";
	}
}
/**
 * The session's shared socket is streaming another request. Not a transport
 * failure: the caller falls back to SSE and must not close the socket.
 */
class CodexWebSocketBusyError extends CodexWebSocketTransportError {}
/**
 * The server failed to commit accepted steering to its automatic successor, so
 * the request that was reading that successor must be sent explicitly instead.
 */
class CodexSteerCommitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CodexSteerCommitError";
	}
}
/** A tool call's input stopped making progress (whitespace flood or repeating lines); the call is unusable. */
class CodexDegenerateToolCallError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CodexDegenerateToolCallError";
	}
}

class CodexProviderStreamError extends Error {
	readonly retryable: boolean;
	/** The most specific failure identifier: the error's `code`, else its `type`. */
	readonly code?: string;
	/** The error's category (`invalid_request_error`), kept apart from its specific `code`. */
	readonly errorType?: string;
	/** The request field the error names (`input[3].tools[0]`). */
	readonly param?: string;
	readonly headers?: HeadersLike;

	constructor(
		message: string,
		retryable: boolean,
		code?: string,
		headers?: HeadersLike,
		detail?: { errorType?: string; param?: string },
	) {
		super(message);
		this.name = "CodexProviderStreamError";
		this.retryable = retryable;
		this.code = code;
		this.errorType = detail?.errorType;
		this.param = detail?.param;
		this.headers = headers;
	}
}

const optionalCodexString = type("unknown").pipe(raw => {
	const out = type("string")(raw);
	return out instanceof type.errors ? undefined : out;
});

const innerErrorDetailSchema = type({
	"code?": optionalCodexString,
	"type?": optionalCodexString,
	"message?": optionalCodexString,
	"param?": optionalCodexString,
	"resets_at?": "unknown",
});

const codexErrorDetailSchema = type("unknown").pipe(raw => {
	const out = innerErrorDetailSchema(raw);
	return out instanceof type.errors ? undefined : out;
});

const innerFailureEventSchema = type({
	"type?": optionalCodexString,
	"code?": optionalCodexString,
	"message?": optionalCodexString,
	"status?": optionalCodexString,
	"error?": codexErrorDetailSchema,
	"response?": type("unknown").pipe(raw => {
		const out = type({
			"error?": codexErrorDetailSchema,
			"message?": optionalCodexString,
			"status?": optionalCodexString,
		})(raw);
		return out instanceof type.errors ? undefined : out;
	}),
});

const codexFailureEventSchema = type("unknown").pipe(raw => {
	const out = innerFailureEventSchema(raw);
	return out instanceof type.errors
		? {
				type: undefined,
				code: undefined,
				message: undefined,
				status: undefined,
				error: undefined,
				response: undefined,
			}
		: out;
});

export function isRetryableCodexFailureEvent(rawEvent: Record<string, unknown>): boolean {
	const event = codexFailureEventSchema(rawEvent);
	if (event instanceof type.errors) {
		return false;
	}
	const error = event.error ?? event.response?.error;
	const code = error?.code ?? error?.type ?? event.code;
	if (code && CODEX_RETRYABLE_EVENT_CODES.has(code.toLowerCase())) {
		return true;
	}
	const message = error?.message ?? event.message ?? event.response?.message;
	return (
		!!message &&
		(CODEX_RETRYABLE_EVENT_MESSAGE.test(message) ||
			AIError.PYTHON_HTTP2_STREAM_RESET_PATTERN.test(message) ||
			AIError.PYTHON_HTTP_INCOMPLETE_CHUNK_PATTERN.test(message))
	);
}

export function createCodexProviderStreamError(rawEvent: Record<string, unknown>): CodexProviderStreamError {
	const event = codexFailureEventSchema(rawEvent);
	if (event instanceof type.errors) {
		return new CodexProviderStreamError("Codex response failed", false);
	}
	const nestedError = event.error ?? event.response?.error;
	const code = nestedError?.code ?? nestedError?.type ?? event.code ?? "";
	const message = event.message ?? "";
	let formattedMessage =
		event.type === "error"
			? formatCodexErrorEvent(rawEvent, code, message)
			: (formatCodexFailure(rawEvent) ?? "Codex response failed");
	const resetsAt = nestedError?.resets_at;
	if (code === "usage_limit_reached" && typeof resetsAt === "number" && resetsAt * 1000 > Date.now()) {
		// Recovery compares all retry-after values, even when the message already names a reset.
		// Keep the absolute deadline so stream cleanup doesn't extend the wait.
		const deadline = new Date(resetsAt * 1000).toJSON();
		if (deadline) formattedMessage += ` retry-after=${deadline}`;
	}
	// The nested error's headers are the specific source; the event's own apply when they carry no retry hint.
	const nestedHeaders = getHeadersFromError(nestedError);
	const headers =
		getRetryAfterMsFromHeaders(nestedHeaders) === undefined ? getHeadersFromError(rawEvent) : nestedHeaders;
	return new CodexProviderStreamError(
		formattedMessage,
		isRetryableCodexFailureEvent(rawEvent),
		code || undefined,
		headers,
		{
			errorType: nestedError?.type,
			param: nestedError?.param,
		},
	);
}

function formatCodexFailure(rawEvent: Record<string, unknown>): string | null {
	const event = codexFailureEventSchema(rawEvent);
	if (event instanceof type.errors) {
		return null;
	}
	const error = event.error ?? event.response?.error;
	const message = error?.message ?? event.message ?? event.response?.message;
	const code = error?.code ?? error?.type ?? event.code;
	const status = event.response?.status ?? event.status;

	const meta: string[] = [];
	if (code) meta.push(`code=${code}`);
	if (status) meta.push(`status=${status}`);

	if (message) {
		const metaText = meta.length ? ` (${meta.join(", ")})` : "";
		return `Codex response failed: ${message}${metaText}`;
	}
	if (meta.length) {
		return `Codex response failed (${meta.join(", ")})`;
	}
	try {
		const rawEventJson = JSON.stringify(rawEvent);
		const truncatedRawEventJson =
			rawEventJson.length <= 800
				? rawEventJson
				: `${rawEventJson.slice(0, 800)}…[truncated ${rawEventJson.length - 800}]`;
		return `Codex response failed: ${truncatedRawEventJson}`;
	} catch {
		return "Codex response failed";
	}
}

function formatCodexErrorEvent(rawEvent: Record<string, unknown>, code: string, message: string): string {
	const detail = formatCodexFailure(rawEvent);
	if (detail) {
		return detail.replace("response failed", "error event");
	}
	const meta: string[] = [];
	if (code) meta.push(`code=${code}`);
	if (message) meta.push(`message=${message}`);
	if (meta.length > 0) {
		return `Codex error event (${meta.join(", ")})`;
	}
	try {
		const rawEventJson = JSON.stringify(rawEvent);
		const truncatedRawEventJson =
			rawEventJson.length <= 800
				? rawEventJson
				: `${rawEventJson.slice(0, 800)}…[truncated ${rawEventJson.length - 800}]`;
		return `Codex error event: ${truncatedRawEventJson}`;
	} catch {
		return "Codex error event";
	}
}
