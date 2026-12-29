import * as fs from "node:fs";
import * as os from "node:os";
import {
	getCodexAccountId,
	isOfficialCodexApiUrl,
	OPENAI_HEADERS,
	OPENAI_HEADER_VALUES,
} from "@oh-my-pi/pi-catalog/wire/codex";
import { isEnoent, isInteractiveHost, once, USER_AGENT, workerHostEntry } from "@oh-my-pi/pi-utils";
import { NO_AUTH_SENTINEL } from "../auth-retry";
import { ConfigurationError } from "../error/validation";
import { usesCodexOpenAIProvider } from "./codex-compatible-input";
import type { Model } from "../types";

// Header contract: openai/codex rust-v0.180.0, login/src/auth/default_client.rs and core/src/client.rs.
const CLIENT_VERSION = "0.180.0";

const platform = once(() => {
	let name = os.type();
	let version = os.release();
	if (process.platform === "win32") name = "Windows";
	if (process.platform === "darwin") {
		name = "Mac OS";
		const plist = fs.readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8");
		version = plist.match(/<key>ProductVersion<\/key>\s*<string>([^<]+)/)?.[1] ?? version;
	} else if (process.platform === "linux") {
		let release: string;
		try {
			release = fs.readFileSync("/etc/os-release", "utf8");
		} catch (error) {
			if (!isEnoent(error)) throw error;
			release = "";
		}
		name = release.match(/^NAME=["']?([^"'\n]+)/m)?.[1] ?? name;
		version = release.match(/^VERSION_ID=["']?([^"'\n]+)/m)?.[1] ?? version;
	}
	return `${name} ${version}; ${os.machine() || "unknown"}`;
});

/** Terminal token, in the same probe order as codex-rs/terminal-detection. */
function terminal(env: NodeJS.ProcessEnv): string {
	const versioned = (name: string, version?: string) => (version?.trim() ? `${name}/${version}` : name);
	if (env.TERM_PROGRAM?.trim() && env.TERM_PROGRAM.toLowerCase() !== "tmux") {
		return versioned(env.TERM_PROGRAM, env.TERM_PROGRAM_VERSION);
	}
	if (env.GHOSTTY_RESOURCES_DIR?.trim()) return "Ghostty";
	if (env.WEZTERM_VERSION !== undefined) return versioned("WezTerm", env.WEZTERM_VERSION);
	if (env.ITERM_SESSION_ID !== undefined || env.ITERM_PROFILE !== undefined || env.ITERM_PROFILE_NAME !== undefined)
		return "iTerm.app";
	if (env.KITTY_WINDOW_ID !== undefined || env.TERM?.includes("kitty")) return "kitty";
	if (env.ALACRITTY_SOCKET !== undefined || env.TERM === "alacritty") return "Alacritty";
	if (env.KONSOLE_VERSION !== undefined) return versioned("Konsole", env.KONSOLE_VERSION);
	if (env.GNOME_TERMINAL_SCREEN !== undefined) return "gnome-terminal";
	if (env.VTE_VERSION !== undefined) return versioned("VTE", env.VTE_VERSION);
	if (env.WT_SESSION !== undefined) return "WindowsTerminal";
	return env.TERM?.trim() ? env.TERM : "unknown";
}

export function codexOriginator(strictMode = false): string {
	if (!strictMode) return OPENAI_HEADER_VALUES.ORIGINATOR_CODEX;
	return isInteractiveHost() ? "codex-tui" : workerHostEntry() ? "codex_exec" : "codex_cli_rs";
}

function codexUserAgent(originator: string): string {
	if (originator === OPENAI_HEADER_VALUES.ORIGINATOR_CODEX) return USER_AGENT;
	const token = terminal(process.env).replace(/[^a-zA-Z0-9._/-]/gu, "_");
	const suffix = originator === "codex_cli_rs" ? "" : ` (${originator}; ${CLIENT_VERSION})`;
	return `${originator}/${CLIENT_VERSION} (${platform()}) ${token}${suffix}`;
}

/** As in codex-http-client, never forward the direct installation header to a provider-selected relay. */
function trustedDestination(endpoint: string): boolean {
	const url = new URL(endpoint);
	if (url.protocol !== "https:" && url.protocol !== "wss:") return false;
	if (url.port || url.username || url.password || url.href.includes("#")) return false;
	const host = url.hostname.replace(/\.$/, "");
	return (
		/^(?:(?:gov|us|eu|au|ca|jp|in|sg|kr|gb|ae|mtls|mtls-us|mtls-eu)\.)?api\.openai\.com$/.test(host) ||
		host === "api.openai.org" ||
		host === "api.openai-staging.com" ||
		host === "chat.openai.com" ||
		/(^|\.)chatgpt(?:-staging)?\.com$/.test(host)
	);
}

/** An API key for a third-party provider is opaque, even when it resembles a ChatGPT token. */
export function codexBackendAccount(model: Model, apiKey: string, oauthAccountId?: string): string | undefined {
	if (apiKey === NO_AUTH_SENTINEL || !usesCodexOpenAIProvider(model)) return undefined;
	return getCodexAccountId(apiKey) ?? oauthAccountId;
}

// Codex 0.180.0 advertises experimental menu entries in registry order, then remote compaction unconditionally.
const experimentalFeatures = ["login_shell_package_path", "network_proxy", "respect_system_proxy"];
export function codexBetaFeatures(enabled: readonly string[] | undefined): string {
	if (!enabled?.length) return OPENAI_HEADER_VALUES.REMOTE_COMPACTION_V2;
	return [
		...experimentalFeatures.filter(feature => enabled.includes(feature)),
		OPENAI_HEADER_VALUES.REMOTE_COMPACTION_V2,
	].join(",");
}

/** Stamp the client after provider headers so HTTP, prewarm and WebSocket identify the same session. */
export function applyCodexClientHeaders(
	headers: Headers,
	endpoint: string,
	installationId: string | undefined,
	internal: boolean,
	configuredRoutingHint?: string | null,
	originator: string = OPENAI_HEADER_VALUES.ORIGINATOR_CODEX,
): void {
	headers.set("user-agent", codexUserAgent(originator));
	headers.set(OPENAI_HEADERS.ORIGINATOR, originator);
	if (internal) {
		headers.set(OPENAI_HEADERS.VERSION, CLIENT_VERSION);
		for (const [name, value] of [
			["openai-organization", process.env.OPENAI_ORGANIZATION],
			["openai-project", process.env.OPENAI_PROJECT],
		] as const) {
			if (value?.trim() && !/[^\x20-\x7e\t]/.test(value)) headers.set(name, value);
			else if (!headers.get(name)?.trim()) headers.delete(name);
		}
	}
	const thread = headers.get(OPENAI_HEADERS.THREAD_ID);
	if (thread) headers.set("x-client-request-id", thread);
	if (installationId && headers.has("authorization") && trustedDestination(endpoint)) {
		headers.set(OPENAI_HEADERS.INSTALLATION_ID, installationId);
	} else headers.delete(OPENAI_HEADERS.INSTALLATION_ID);
	if (!headers.has("x-codex-exclude-stream-fields")) {
		headers.set("x-codex-exclude-stream-fields", "delta.sequence_number,reasoning.added.encrypted_content");
	}
	if (headers.get("x-codex-guardian") === "reviewer") headers.delete(OPENAI_HEADERS.ROUTING_HINT);
	else if (!internal || !headers.has(OPENAI_HEADERS.ACCOUNT_ID)) {
		if (configuredRoutingHint) headers.set(OPENAI_HEADERS.ROUTING_HINT, configuredRoutingHint);
		else headers.delete(OPENAI_HEADERS.ROUTING_HINT);
	}
}

/** Finalize HTTP compaction routes that do not go through the streaming transport. */
export function applyCodexGatewayHeaders(
	headers: Record<string, string>,
	model: Model,
	endpoint: string,
	apiKey: string,
): void {
	if ((model.remoteCompaction?.api ?? model.api) !== "codex-compatible-responses") return;
	const wire = new Headers();
	for (const [name, value] of Object.entries(headers)) wire.set(name, value);
	if (apiKey === NO_AUTH_SENTINEL) wire.delete("authorization");
	else wire.set("authorization", `Bearer ${apiKey}`);
	wire.delete("x-api-key");
	applyCodexClientHeaders(
		wire,
		endpoint,
		wire.get(OPENAI_HEADERS.INSTALLATION_ID) ?? undefined,
		usesCodexOpenAIProvider(model),
		model.headers && new Headers(model.headers).get(OPENAI_HEADERS.ROUTING_HINT),
		codexOriginator(model.strictMode),
	);
	wire.set("accept-encoding", "zstd,gzip");
	for (const name in headers) delete headers[name];
	for (const [name, value] of wire) headers[name] = value;
}

// These are reserved even when absent on a particular turn (notably the first frame and Lite requests).
const managedFields: Record<string, true> = {
	["__proto__"]: true,
	constructor: true as const,
	prototype: true,
	type: true,
	model: true,
	input: true,
	instructions: true,
	prompt: true,
	tools: true,
	tool_choice: true,
	parallel_tool_calls: true,
	store: true,
	stream: true,
	stream_options: true,
	background: true,
	generate: true,
	previous_response_id: true,
	conversation: true,
	client_metadata: true,
	prompt_cache_key: true,
	prompt_cache_retention: true,
	prompt_cache_options: true,
	request_country: true,
	access_programs: true,
	service_tier: true,
	reasoning: true,
	text: true,
	include: true,
	max_output_tokens: true,
	max_completion_tokens: true,
	safety_identifier: true,
};

/** Add gateway fields to a fresh wire body, never to a shared model or a frozen compaction prefix. */
export function applyCodexGatewayBody(body: object, model: Model, endpoint: string): void {
	if (model.api !== "codex-compatible-responses" || !model.compat || !("extraBody" in model.compat)) return;
	const extra = model.compat.extraBody;
	if (!extra) return;
	const official = isOfficialCodexApiUrl(endpoint);
	for (const key of Object.keys(extra)) {
		if (Object.hasOwn(managedFields, key)) {
			if (official) continue;
			throw new ConfigurationError(`Codex manages compat.extraBody.${key}; remove the override`);
		}
		// A frozen V2 prefix can carry gateway fields from a turn sent to another endpoint.
		if (official) Reflect.deleteProperty(body, key);
		else if (!Object.hasOwn(body, key)) Reflect.set(body, key, extra[key]);
	}
}
