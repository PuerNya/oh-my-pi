import type { CodexResponsesApi } from "@oh-my-pi/pi-catalog/types";
import { $env, $flag } from "@oh-my-pi/pi-utils";
import type { Model } from "../types";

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
