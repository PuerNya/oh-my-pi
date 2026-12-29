import { Effort, resolveUltraEffort } from "@oh-my-pi/pi-catalog/effort";
import type { Api, CodexResponsesApi } from "@oh-my-pi/pi-catalog/types";
import {
	getSupportedEfforts,
	minimumSupportedEffort,
	requireSupportedEffort,
} from "@oh-my-pi/pi-catalog/model-thinking";

import { $env } from "@oh-my-pi/pi-utils";
import type { Model, ReasoningSummary } from "../../types";
import type { ResponseFormatTextJSONSchemaConfig } from "../openai-responses-wire";
import { stripOpenAIResponsesInternalMetadataForReplay } from "../../utils";
import { codexContentSource, CodexItemMetadata } from "../codex-compatible-items";
import {
	type CodexInputContext,
	codexInputMessage,
	codexPrefixId,
	codexRequestPolicy,
	projectCodexItemId,
	projectCodexReplayItem,
	syntheticCodexResultId,
	usesCodexOpenAIProvider,
} from "../codex-compatible-input";
import {
	mapOpenAIReasoningEffort,
	type ResponsesToolCallKind,
	responsesToolCallKind,
	responsesToolOutputKind,
} from "../openai-shared";

/** Reasoning replay scope for the Codex Responses API (`reasoning.context`). */
export type CodexReasoningContext = "auto" | "current_turn" | "all_turns";

/** User-facing effort levels accepted by Codex request options. */
type CodexCallerEffort = `${Effort}`;

/** Caller literal → catalog `Effort` bridge (the enum is nominal). */
const EFFORT_BY_NAME: Record<CodexCallerEffort, Effort> = {
	minimal: Effort.Minimal,
	low: Effort.Low,
	medium: Effort.Medium,
	high: Effort.High,
	xhigh: Effort.XHigh,
	max: Effort.Max,
	persistent: Effort.Persistent,
	ultra: Effort.Ultra,
};

export interface ReasoningConfig {
	effort: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "disabled";
	summary?: ReasoningSummary;
	context?: CodexReasoningContext;
	/** Pro reasoning serving mode (gpt-5.6+ catalog pro aliases). */
	mode?: "pro";
}

export interface CodexRequestOptions {
	/** User-facing effort; maps 1:1 onto the wire tier of the same name. */
	reasoningEffort?: CodexCallerEffort | "none";
	/** Suppress native reasoning by sending `reasoning.effort: "none"`. */
	reasoningOff?: boolean;
	reasoningSummary?: ReasoningConfig["summary"] | null;
	/** Explicit `reasoning.context` override. Omitted by default; Responses Lite forces `all_turns` as required by that transport. */
	reasoningContext?: CodexReasoningContext;
	textVerbosity?: "low" | "medium" | "high";
	include?: string[];
	/**
	 * Responses Lite transport opt-in. Normal inference defaults to full
	 * Responses so the model can emit independent tool calls in parallel.
	 */
	responsesLite?: boolean;
}

export interface InputItem {
	id?: string | null;
	type?: string | null;
	role?: string;
	author?: string;
	recipient?: string;
	content?: unknown;
	internal_chat_message_metadata_passthrough?: unknown;
	call_id?: string | null;
	execution?: "client" | "server" | string | null;
	status?: string | null;
	name?: string;
	output?: unknown;
	arguments?: unknown;
	action?: unknown;
	actions?: unknown;
	pending_safety_checks?: unknown;
	acknowledged_safety_checks?: unknown;
	/** `additional_tools` developer item payload (Responses Lite). */
	tools?: unknown;
}

export interface RequestBody {
	model: string;
	store?: boolean;
	stream?: boolean;
	instructions?: string;
	input?: InputItem[];
	tools?: unknown;
	tool_choice?: unknown;
	/** Concurrent reasoning-summary delivery (codex-rs `StreamOptions`). */
	stream_options?: { reasoning_summary_delivery: "sequential_cutoff" };
	// Sampling controls (temperature/top_p/top_k/min_p/presence_penalty/
	// repetition_penalty/frequency_penalty/stop) are intentionally absent: the
	// Codex backend rejects every one with a 400 `Unsupported parameter`, so
	// the transformer never sets them (#3117).
	reasoning?: Partial<ReasoningConfig>;
	text?: {
		verbosity?: "low" | "medium" | "high";
		format?: ResponseFormatTextJSONSchemaConfig;
	};
	include?: string[];
	prompt_cache_key?: string;
	prompt_cache_retention?: "in_memory" | "24h";
	client_metadata?: Record<string, string>;
	max_output_tokens?: number;
	max_completion_tokens?: number;
	service_tier?: "auto" | "default" | "flex" | "scale" | "priority" | "ultrafast" | null;
	/** Explicit cyber access program for this request; see `openai-codex/access-programs.ts`. */
	access_programs?: { cyber: string };
	[key: string]: unknown;
}

/**
 * Explicit request and environment choices precede the compatible adapter's model defaults.
 * Calls without a compatible model retain the original adapter's opt-in behavior.
 */
export function resolveCodexResponsesLite(requested?: boolean, compatibleModel?: Model): boolean {
	if (requested !== undefined) return requested;
	const env = $env.PI_CODEX_RESPONSES_LITE?.trim().toLowerCase();
	if (env === "1" || env === "true") return true;
	if (env === "0" || env === "false") return false;
	return compatibleModel
		? (compatibleModel.useResponsesLite ?? codexRequestPolicy(compatibleModel).codexResponsesLite === true)
		: false;
}

/**
 * Codex enables sequential cutoff only for OpenAI. The original OMP adapter
 * retains its opt-in behavior.
 */
function concurrentSummariesEnabled(model: Model<CodexResponsesApi>): boolean {
	if (model.api === "codex-compatible-responses" && !usesCodexOpenAIProvider(model)) return false;
	const env = $env.PI_CODEX_CONCURRENT_SUMMARIES?.trim().toLowerCase();
	if (!env) return model.api === "codex-compatible-responses";
	return env === "1" || env === "true";
}

/** Wire tier of the model's lowest effort, which a `minimizeEffort` request runs at. */
export function lowestCodexWireEffort(model: Model<CodexResponsesApi>): ReasoningConfig["effort"] | undefined {
	const lowest = minimumSupportedEffort(model);
	return lowest === undefined ? undefined : codexWireEffort(model, lowest);
}

/**
 * Remap a supported effort to the wire tier. Persistent is a local selector
 * for `disabled`, distinct from reasoning off (`none`). A mapped value outside the Codex wire
 * vocabulary is a broken compat/model effort map — fail loudly rather than
 * silently sending a different tier.
 */
export function codexWireEffort(model: Model<CodexResponsesApi>, effort: Effort): ReasoningConfig["effort"] {
	if (effort === Effort.Persistent) {
		const mapped = model.thinking?.effortMap?.[effort];
		if (mapped !== "disabled") {
			throw new Error(`Missing persistent reasoning mapping for ${model.provider}/${model.id}`);
		}
		return mapped;
	}
	if (effort === Effort.Ultra) {
		if (model.api !== "codex-compatible-responses") throw new Error("Ultra reasoning requires a Codex gateway");
		const selected = resolveUltraEffort(getSupportedEfforts(model), model.thinking?.effortMap?.[Effort.Ultra]);
		return codexWireEffort(model, selected);
	}
	const mapped = mapOpenAIReasoningEffort(model, model.compat, effort);
	switch (mapped) {
		case "none":
		case "minimal":
		case "low":
		case "medium":
		case "high":
		case "xhigh":
		case "max":
			return mapped;
		default:
			throw new Error(
				`Effort map for ${model.provider}/${model.id} produced invalid Codex reasoning effort "${mapped}"`,
			);
	}
}

/** Resolve the requested tier before session pinning, including the model's supported ladder. */
export function requestedCodexWireEffort(
	model: Model<CodexResponsesApi>,
	effort: NonNullable<CodexRequestOptions["reasoningEffort"]>,
): ReasoningConfig["effort"] {
	return effort === "none" ? "none" : codexWireEffort(model, requireSupportedEffort(model, EFFORT_BY_NAME[effort]));
}

function getReasoningConfig(
	model: Model<CodexResponsesApi>,
	effort: NonNullable<CodexRequestOptions["reasoningEffort"]>,
	options: CodexRequestOptions,
): ReasoningConfig {
	const config: ReasoningConfig = {
		effort: requestedCodexWireEffort(model, effort),
	};
	// The backend only emits reasoning summaries when `reasoning.summary` is
	// present: omitting it yields zero `response.reasoning_summary_text.*`
	// events (measured against gpt-5.5, gpt-5.6-sol and gpt-5.6-terra). So
	// `undefined` means "default on" — matching `applyResponsesCompatPolicy`
	// on the plain Responses path — and only an explicit `null` (the caller
	// hiding thinking) opts out.
	if (options.reasoningSummary !== null && model.compat.supportsReasoningSummary) {
		config.summary = options.reasoningSummary ?? "auto";
	}
	return config;
}
function filterInput(
	input: InputItem[] | undefined,
	modalities: readonly string[],
	compatible?: CodexInputContext,
): InputItem[] | undefined {
	if (!Array.isArray(input)) return input;

	return input
		.filter(item => item.type !== "item_reference")
		.map(item => {
			if (compatible) {
				if (compatible.internal && item.internal_chat_message_metadata_passthrough instanceof CodexItemMetadata)
					return projectCodexItemId(item);
				return projectCodexReplayItem(item, compatible.internal, compatible.responsesLite, modalities);
			}
			return stripOpenAIResponsesInternalMetadataForReplay(
				item,
				item.type !== "computer_call" &&
					item.type !== "video_metadata_call" &&
					item.type !== "video_read_call" &&
					item.id != null
					? "drop-id"
					: "preserve",
			);
		});
}

const CODEX_ORPHAN_OUTPUT_LIMIT = 16_000;
/** Placeholder output for a tool call whose result never landed in the input. */
const CODEX_INTERRUPTED_TOOL_OUTPUT =
	"[No tool output recorded: the tool call was interrupted before it produced a result.]";

function orphanFunctionOutputToMessage(item: InputItem, callId: string): InputItem {
	const itemRecord = item as unknown as Record<string, unknown>;
	const toolName = typeof itemRecord.name === "string" ? itemRecord.name : "tool";
	let text = "";
	try {
		const output = itemRecord.output;
		text = typeof output === "string" ? output : JSON.stringify(output);
	} catch {
		text = String(itemRecord.output ?? "");
	}
	if (text.length > CODEX_ORPHAN_OUTPUT_LIMIT) {
		text = `${text.slice(0, CODEX_ORPHAN_OUTPUT_LIMIT)}\n...[truncated]`;
	}
	return {
		type: "message",
		role: "assistant",
		content: `[Previous ${toolName} result; call_id=${callId}]: ${text}`,
	} as InputItem;
}

/**
 * Repair both halves of unpaired tool exchanges so the Responses input grammar
 * stays valid — the API rejects either orphan with a 400:
 *
 * - `function_call_output` / `custom_tool_call_output` with no matching call →
 *   folded into an assistant message (`400 No tool call found for … output`).
 *   Regression of #472 / #1351.
 * - `function_call` / `custom_tool_call` with no matching `*_output` → a
 *   placeholder output is synthesized immediately after the call
 *   (`400 No tool output found for function call …`). Hit when the user
 *   branches/navigates the session tree to a node that ends on a tool call (the
 *   tool-result child is dropped from the reconstructed history) or when a turn
 *   is aborted/crashes after the call streamed but before its result persisted.
 */

/**
 * Sanitize an OpenAI Responses/Codex tool call ID to <= 64 characters and valid charset.
 * Composite IDs with '|' or '\n' have their secondary/item part stripped.
 * Hashing is anchored on the canonical base part so assistant and result composites
 * with different item halves stay identical. Short lossy changes include a hash suffix
 * to preserve collision resistance across distinct IDs.
 */
export function sanitizeCodexCallId(rawCallId: string): string {
	if (!rawCallId) return `call_${Bun.hash("empty").toString(36)}`;
	const sep = rawCallId.search(/[\n|]/);
	const base = sep > 0 ? rawCallId.slice(0, sep) : sep === 0 ? rawCallId.slice(1) : rawCallId;
	const sanitized = base.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+$/, "");
	if (sanitized.length > 0 && sanitized.length <= 64 && sanitized === base) {
		return sanitized;
	}
	const hash = Bun.hash(base || rawCallId).toString(36);
	const effectiveBase = sanitized.length > 0 ? sanitized : "call";
	const prefixLen = Math.max(0, 63 - hash.length);
	return `${effectiveBase.slice(0, prefixLen)}_${hash}`.slice(0, 64);
}

export function normalizeForeignCodexToolCallId(id: string): string {
	const sep = id.search(/[\n|]/);
	const normalizedCallId = sanitizeCodexCallId(id);
	return sep > 0 ? normalizedCallId + id.slice(sep) : normalizedCallId;
}

/**
 * In-place mutates the `call_id` property on every input item in the array to conform
 * to the OpenAI Responses/Codex 64-character limit and valid charset constraints.
 */
export function sanitizeInputCallIds(input: InputItem[], copyOnChange = false): void {
	for (let index = 0; index < input.length; index++) {
		const item = input[index];
		if (typeof item.call_id !== "string") continue;
		const callId = sanitizeCodexCallId(item.call_id);
		if (callId === item.call_id) continue;
		if (copyOnChange) input[index] = { ...item, call_id: callId };
		else item.call_id = callId;
	}
}

type PairKind = ResponsesToolCallKind | "search";

function pairCallKind(item: InputItem, compatible: boolean): PairKind | undefined {
	if (compatible && item.type === "local_shell_call") return "function";
	if (compatible && item.type === "tool_search_call") return "search";
	return responsesToolCallKind(item.type);
}

function pairOutputKind(item: InputItem, compatible: boolean): PairKind | undefined {
	if (compatible && item.type === "tool_search_output") return "search";
	return responsesToolOutputKind(item.type);
}

/** Normalize a compatible compaction transcript without modifying stored items. */
export function repairCodexToolPairs(input: Record<string, unknown>[]): Record<string, unknown>[];
export function repairCodexToolPairs(input: InputItem[]): InputItem[];
export function repairCodexToolPairs(input: InputItem[]): InputItem[] {
	return repairToolCallPairs(input, true);
}

function repairToolCallPairs(input: InputItem[], compatible: boolean): InputItem[] {
	const callKinds = new Map<string, PairKind>();
	const outputKinds = new Map<string, PairKind>();
	const key = (kind: PairKind, id: string) => (compatible ? `${kind}:${id}` : id);
	for (const item of input) {
		const callId = item.call_id;
		if (typeof callId !== "string") continue;
		const callKind = pairCallKind(item, compatible);
		const outputKind = pairOutputKind(item, compatible);
		if (callKind) callKinds.set(key(callKind, callId), callKind);
		if (outputKind) outputKinds.set(key(outputKind, callId), outputKind);
	}

	const repaired: InputItem[] = [];
	for (const item of input) {
		const callId = typeof item.call_id === "string" ? item.call_id : undefined;
		const callKind = pairCallKind(item, compatible);
		const outputKind = pairOutputKind(item, compatible);
		if (outputKind && callId !== undefined && callKinds.get(key(outputKind, callId)) !== outputKind) {
			if (compatible && (outputKind === "function" || outputKind === "custom" || outputKind === "search")) {
				if (outputKind === "search" && item.execution === "server") repaired.push(item);
			} else {
				repaired.push(orphanFunctionOutputToMessage(item, callId));
			}
			continue;
		}
		if (callKind && callId !== undefined && outputKinds.get(key(callKind, callId)) !== callKind) {
			if (callKind === "search") {
				repaired.push(item, {
					type: "tool_search_output",
					...(item.id && { id: syntheticCodexResultId("tso", item.id) }),
					call_id: callId,
					status: "completed",
					execution: "client",
					tools: [],
				});
				continue;
			}
			if (callKind === "computer") {
				repaired.push({
					type: "message",
					role: "assistant",
					content: `[Computer call interrupted before a screenshot was recorded; call_id=${callId}]`,
				});
				continue;
			}
			if (callKind === "video_metadata") {
				repaired.push(item, {
					type: "video_metadata_call_output",
					execution: "client",
					call_id: callId,
					output: CODEX_INTERRUPTED_TOOL_OUTPUT,
				});
				continue;
			}
			if (callKind === "video_read") {
				repaired.push(item, {
					type: "video_read_call_output",
					execution: "client",
					call_id: callId,
					status: "completed",
					output: CODEX_INTERRUPTED_TOOL_OUTPUT,
				});
				continue;
			}
			repaired.push(item, {
				type: callKind === "custom" ? "custom_tool_call_output" : "function_call_output",
				...(compatible &&
					item.id && {
						id: syntheticCodexResultId(callKind === "custom" ? "ctco" : "fco", item.id),
					}),
				call_id: callId,
				output: compatible ? "aborted" : CODEX_INTERRUPTED_TOOL_OUTPUT,
			});
			continue;
		}
		repaired.push(item);
	}
	return repaired;
}

/**
 * Responses Lite requests must not pin image detail levels: codex-rs strips
 * `detail` from every input image (message content and tool outputs) before
 * sending, letting the server choose.
 */
function stripImageDetails(input: InputItem[], copyOnChange: boolean): void {
	for (let i = 0; i < input.length; i++) {
		const item = input[i];
		if (!item || typeof item !== "object") continue;
		for (const key of ["content", "output"] as const) {
			const collection = item[key];
			if (!Array.isArray(collection)) continue;
			let copy: unknown[] | undefined;
			for (let j = 0; j < collection.length; j++) {
				const part = collection[j];
				if (part?.type !== "input_image" || part.detail === undefined) continue;
				if (!copyOnChange) part.detail = undefined;
				else {
					copy ??= collection.slice();
					copy[j] = { ...part, detail: undefined };
				}
			}
			if (copy) input[i] = { ...input[i], [key]: copy };
		}
	}
}

/**
 * Structural view of a Responses-style body mutated by the Lite rewrite.
 * Loose (`unknown`) property types let the turn transformer (`RequestBody`)
 * and the agent's remote-compaction payloads reuse one shaper.
 */
export interface CodexLiteShapedBody {
	instructions?: unknown;
	prompt_cache_key?: unknown;
	tools?: unknown;
	tool_choice?: unknown;
	input?: unknown;
	parallel_tool_calls?: unknown;
}

/** Request fields codex-rs serializes ahead of `input` (`ResponsesApiRequest`, `ResponseCreateWsRequest`). */
const CODEX_ROUTING_FIELDS = ["type", "model", "stream", "service_tier", "previous_response_id"] as const;
const CODEX_COMPATIBLE_FIELDS = [
	...CODEX_ROUTING_FIELDS,
	"input",
	"tools",
	"tool_choice",
	"parallel_tool_calls",
	"reasoning",
	"store",
	"stream_options",
	"include",
	"prompt_cache_key",
	"prompt_cache_options",
	"text",
	"generate",
	"client_metadata",
	"access_programs",
	"request_country",
] as const;

/**
 * Order routing fields first, then the remaining Codex wire fields for the
 * compatible adapter. Since 0.161 (openai/codex#49675) codex-rs
 * serializes `model`, `stream` and `service_tier` before a potentially
 * multi-megabyte `input`, so gateways can route on the leading bytes.
 * WebSocket frames keep `type` first, as serde's tagged enum does.
 */
export function withCodexRoutingFieldsFirst<T extends object>(body: T, api?: Api): T {
	const ordered: Record<string, unknown> = {};
	for (const key of api === "codex-compatible-responses" ? CODEX_COMPATIBLE_FIELDS : CODEX_ROUTING_FIELDS) {
		if (Object.hasOwn(body, key)) ordered[key] = (body as Record<string, unknown>)[key];
	}
	for (const [key, value] of Object.entries(body)) {
		if (!Object.hasOwn(ordered, key)) ordered[key] = value;
	}
	return ordered as T;
}

/** Content-item kind codex-rs tags its base-instructions developer message with. */
const CODEX_BASE_INSTRUCTIONS_KIND = "model.base_instructions";

/**
 * Moves top-level `instructions` into a leading developer message in place, as
 * codex-rs has done for every Responses and `/responses/compact` request since
 * 0.162 (openai/codex#51156): `BaseInstructionsFragment`, tagged
 * `model.base_instructions`, with id `msg_<uuidv5(uuidv5(OID, thread), text)>`.
 * The compatible adapter uses the thread independently of cache policy;
 * the original adapter derives it from the prompt cache key.
 */
export function moveCodexInstructionsToInput(body: CodexLiteShapedBody, compatible?: CodexInputContext): void {
	const text = body.instructions;
	delete body.instructions;
	if (typeof text !== "string" || text.length === 0) return;
	const thread = compatible?.threadId ?? (typeof body.prompt_cache_key === "string" ? body.prompt_cache_key : "");
	const id = thread ? codexPrefixId("msg", thread, text) : undefined;
	const item: InputItem = {
		...(compatible ? { type: "message", id } : { ...(id ? { id } : {}), type: "message" }),
		role: "developer",
		content: [{ type: "input_text", text }],
	};
	if (compatible?.internal !== false) {
		item.internal_chat_message_metadata_passthrough = {
			content_item_kinds: [CODEX_BASE_INSTRUCTIONS_KIND],
			...(compatible?.responsesLite && {
				content_item_metadata: [codexContentSource(CODEX_BASE_INSTRUCTIONS_KIND)],
			}),
		};
	}
	body.input = [item, ...(Array.isArray(body.input) ? body.input : [])];
}

/**
 * Applies the Responses Lite body contract in place (codex-rs
 * `build_responses_request` with `use_responses_lite`): strips pinned image
 * detail, forces parallel tool calling off, moves tools into a leading
 * `additional_tools` developer item ahead of the base-instructions message
 * ({@link moveCodexInstructionsToInput}), then omits top-level `tools`. Because the
 * rewrite removes top-level `tools`, a forced hosted-tool choice (e.g.
 * `{ type: "web_search" }`) would leave the backend unable to validate the
 * choice against a tools collection and it rejects the request with HTTP 400
 * (#5771). Native computer and named-function choices preserve exact forcing
 * by isolating the selected declaration and using `"required"`; other hosted
 * choices fall back to `"auto"`. Explicit string constraints such as `"none"`
 * and `"required"` remain valid. Shared by normal turns and both remote-compaction
 * paths — codex-rs routes `/responses/compact` through the same builder.
 */
export function applyCodexResponsesLiteShape(body: CodexLiteShapedBody, compatible?: CodexInputContext): void {
	moveCodexInstructionsToInput(body, compatible);
	const input = Array.isArray(body.input) ? body.input : [];
	stripImageDetails(input, !!compatible);
	if (!compatible) sanitizeInputCallIds(input);
	body.parallel_tool_calls = false;
	const declaredTools = Array.isArray(body.tools) ? body.tools : [];
	let additionalTools = declaredTools;
	if (body.tool_choice && typeof body.tool_choice === "object" && "type" in body.tool_choice) {
		const choice = body.tool_choice;
		const selected = declaredTools.find(tool => {
			if (tool === null || typeof tool !== "object" || !("type" in tool)) return false;
			if (choice.type === "computer") return tool.type === "computer";
			return (
				choice.type === "function" &&
				tool.type === "function" &&
				"name" in choice &&
				typeof choice.name === "string" &&
				"name" in tool &&
				tool.name === choice.name
			);
		});
		if (selected) {
			additionalTools = [selected];
			body.tool_choice = "required";
		}
	}
	if (!compatible || additionalTools.length > 0) {
		const declaration = {
			type: "additional_tools",
			...(compatible && { id: codexPrefixId("at", compatible.threadId, JSON.stringify(additionalTools)) }),
			role: "developer",
			tools: additionalTools,
		};
		body.input = [declaration, ...input];
	}
	if (body.tool_choice !== "none" && body.tool_choice !== "required") {
		body.tool_choice = "auto";
	}
	delete body.tools;
}

export async function transformRequestBody(
	body: RequestBody,
	model: Model<CodexResponsesApi>,
	options: CodexRequestOptions = {},
	prompt?: { developerMessages: string[]; compatible?: CodexInputContext },
): Promise<RequestBody> {
	body.store = false;
	body.stream = true;
	const responsesLite = resolveCodexResponsesLite(options.responsesLite, prompt?.compatible ? model : undefined);
	if (prompt?.compatible) prompt.compatible.responsesLite = responsesLite;

	if (body.input && Array.isArray(body.input)) {
		const input = prompt?.compatible ? repairToolCallPairs(body.input, true) : body.input;
		body.input = filterInput(input, model.input, prompt?.compatible);
		if (body.input && !prompt?.compatible) {
			sanitizeInputCallIds(body.input);
			body.input = repairToolCallPairs(body.input, false);
		}
	}

	if (prompt?.developerMessages && prompt.developerMessages.length > 0) {
		const developerMessages: InputItem[] = prompt.developerMessages.map((text, index) => {
			const content = [{ type: "input_text", text }];
			return prompt.compatible
				? codexInputMessage(prompt.compatible, "developer", content, `developer:${index}:${Bun.hash(text)}`)
				: { type: "message", role: "developer", content };
		});
		const input = Array.isArray(body.input) ? body.input : [];
		body.input = [...developerMessages, ...input];
	}

	if (!prompt?.compatible) {
		let finalInstruction = prompt?.developerMessages.findLast(text => text.trim().length > 0);
		if (finalInstruction === undefined && Array.isArray(body.input)) {
			for (let itemIndex = body.input.length - 1; itemIndex >= 0; itemIndex -= 1) {
				const item = body.input[itemIndex];
				if (item.role !== "developer" || !Array.isArray(item.content)) continue;
				for (let partIndex = item.content.length - 1; partIndex >= 0; partIndex -= 1) {
					const part = item.content[partIndex];
					if (
						part &&
						typeof part === "object" &&
						"type" in part &&
						part.type === "input_text" &&
						"text" in part &&
						typeof part.text === "string" &&
						part.text.trim().length > 0
					) {
						finalInstruction = part.text;
						break;
					}
				}
				if (finalInstruction !== undefined) break;
			}
		}
		if (
			finalInstruction === undefined &&
			typeof body.instructions === "string" &&
			body.instructions.trim().length > 0
		) {
			finalInstruction = body.instructions;
		}
		if (finalInstruction !== undefined) {
			const input = Array.isArray(body.input) ? body.input : [];
			let hasVisibleInput = false;
			for (const item of input) {
				if (item.role !== "developer") {
					hasVisibleInput = true;
					break;
				}
			}
			if (!hasVisibleInput) {
				body.input = [
					...input,
					{
						type: "message",
						role: "user",
						content: [{ type: "input_text", text: finalInstruction }],
					},
				];
			}
		}
	}
	if (responsesLite) applyCodexResponsesLiteShape(body, prompt?.compatible);
	else moveCodexInstructionsToInput(body, prompt?.compatible);

	const summary = model.compat.supportsReasoningSummary ? options.reasoningSummary : undefined;
	if (options.reasoningOff || options.reasoningEffort !== undefined || summary || responsesLite) {
		const reasoningConfig: Partial<ReasoningConfig> = options.reasoningOff
			? { effort: "none" }
			: options.reasoningEffort !== undefined
				? getReasoningConfig(model, options.reasoningEffort, options)
				: summary
					? { summary }
					: {};
		body.reasoning = {
			...body.reasoning,
			...reasoningConfig,
		};
		// Lite requires `all_turns` even for opaque/codenamed model ids. Only explicit
		// full-transport overrides are gated by the known model wire generation.
		if (responsesLite) {
			body.reasoning.context = "all_turns";
		} else if (!prompt?.compatible && options.reasoningContext !== undefined) {
			if (options.reasoningContext === "all_turns" && !model.compat.supportsAllTurnsReasoningContext) {
				delete body.reasoning.context;
			} else {
				body.reasoning.context = options.reasoningContext;
			}
		}
	} else {
		delete body.reasoning;
	}
	if (!model.compat.supportsReasoningSummary && body.reasoning) {
		delete body.reasoning.summary;
	}
	// Catalog pro aliases (`gpt-5.6-*-pro`): applied after the effort branch so
	// the mode is sent even when no effort is set (the branch above deletes
	// `body.reasoning` in that case) — mode and effort are independent fields.
	if (model.reasoningMode && !options.reasoningOff) {
		body.reasoning = { ...body.reasoning, mode: model.reasoningMode };
	}

	// Sequential cutoff delivers complete summary sections without blocking output.
	if (body.reasoning?.summary !== undefined && concurrentSummariesEnabled(model)) {
		body.stream_options = { reasoning_summary_delivery: "sequential_cutoff" };
	} else {
		delete body.stream_options;
	}

	if (options.textVerbosity !== undefined) {
		body.text = {
			...body.text,
			verbosity: options.textVerbosity,
		};
	}

	if (prompt?.compatible) {
		body.include = ["reasoning.encrypted_content"];
		if (prompt.compatible.internal && options.include?.includes("output.encrypted_content")) {
			body.include.push("output.encrypted_content");
		}
	} else {
		const include = new Set(Array.isArray(options.include) ? options.include : []);
		include.add("reasoning.encrypted_content");
		body.include = Array.from(include);
	}

	delete body.max_output_tokens;
	delete body.max_completion_tokens;

	return body;
}
