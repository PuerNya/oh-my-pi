import type { CodexResponsesApi } from "@oh-my-pi/pi-catalog/types";
import { $env, $flag } from "@oh-my-pi/pi-utils";
import { CODEX_NATIVE_LANE_STEER_REJECTED_CODE } from "../error";
import type { Model } from "../types";

// The native-lane steering rejection is replayable: the session stops steering
// first, so the replay cannot trip it again. `upstream_stream_truncated` and
// `upstream_stream_break` are gateways' in-band stand-ins for a cut upstream
// stream — the same failure as an EOF before the terminal event, which already retries.
export const CODEX_RETRYABLE_EVENT_CODES: ReadonlySet<string> = new Set([
	"model_error",
	"server_error",
	"internal_error",
	"upstream_stream_break",
	"upstream_stream_truncated",
	CODEX_NATIVE_LANE_STEER_REJECTED_CODE,
]);

/** Read the optional process-wide Codex WebSocket override. */
export function getOpenAICodexWebSocketEnvValue(): boolean | undefined {
	return $env.PI_CODEX_WEBSOCKET === undefined ? undefined : $flag("PI_CODEX_WEBSOCKET");
}

/** Unset keeps automatic gateway transport without opting into speculative prewarming. */
export function codexGatewayWebSocketPreference(model: Model, request?: boolean): boolean | undefined {
	if (model.preferWebsockets === false || request === false) return false;
	return getOpenAICodexWebSocketEnvValue() ?? request ?? model.preferWebsockets;
}

/** Resolve explicit WebSocket preference for prewarming and transport reporting. */
export function isOpenAICodexWebSocketPreferred(
	model: Model<CodexResponsesApi>,
	options?: { preferWebsockets?: boolean },
): boolean {
	if (model.api === "codex-compatible-responses")
		return codexGatewayWebSocketPreference(model, options?.preferWebsockets) === true;
	const envValue = getOpenAICodexWebSocketEnvValue();
	if (envValue !== undefined) return envValue;
	if (options?.preferWebsockets === false) return false;
	return options?.preferWebsockets === true || model.preferWebsockets === true;
}
