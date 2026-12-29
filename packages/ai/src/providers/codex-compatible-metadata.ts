import { OPENAI_HEADERS } from "@oh-my-pi/pi-catalog/wire/codex";
import { asRecord } from "@oh-my-pi/pi-utils";
import { ConfigurationError } from "../error/validation";

const MAX_TURN_METADATA_BYTES = 8096;

const reservedKeys: Record<string, "filter" | "reject"> = {
	sampling_request_id: "filter",
	predecessor_response_ids: "filter",
	ws_request_header_oai_client_session: "filter",
	guardian_recorded_items: "filter",
	window_number: "filter",
	forked_from_ordinal_exclusive: "filter",
	analytics_enabled: "filter",
	// Keep accepting but ignoring the provider's own identity fields.
	model: "filter",
	originator: "filter",
	reasoning_effort: "filter",
	guardian_credits_requested: "reject",
	installation_id: "reject",
	[OPENAI_HEADERS.INSTALLATION_ID]: "reject",
	session_id: "reject",
	thread_id: "reject",
	agent_name: "reject",
	turn_id: "reject",
	window_id: "reject",
	context_window_id: "reject",
	[OPENAI_HEADERS.WINDOW_ID]: "reject",
	[OPENAI_HEADERS.TURN_METADATA]: "reject",
	[OPENAI_HEADERS.PARENT_THREAD_ID]: "reject",
	[OPENAI_HEADERS.SUBAGENT]: "reject",
	request_kind: "reject",
	compaction: "reject",
	code_mode_tool_names: "reject",
	tool_namespaces_info: "reject",
	turn_started_at_unix_ms: "reject",
	history_ingest_requested: "reject",
	history_initialization: "reject",
	forked_from_thread_id: "reject",
	parent_thread_id: "reject",
	parent_turn_id: "reject",
	root_turn_id: "reject",
	subagent_kind: "reject",
	thread_source: "reject",
	turn_trigger: "reject",
	sandbox: "reject",
	sandbox_mode: "reject",
	auto_review_enabled: "reject",
	node_repl_auto_review_required: "reject",
	node_repl_disabled: "reject",
	workspaces: "reject",
};

export function isReservedCodexMetadataKey(key: string): boolean {
	return Object.hasOwn(reservedKeys, key);
}

/** Validate before filtering: legacy reserved entries also count against caller limits. */
export function validateCodexExtraMetadata(extra: Readonly<Record<string, string>>): void {
	let count = 0;
	for (const key in extra) {
		if (!Object.hasOwn(extra, key)) continue;
		if (++count > 16) throw new ConfigurationError("responses_api_metadata may contain at most 16 entries");
		if (key.length > 64 || !/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(key)) {
			throw new ConfigurationError("responses_api_metadata keys must be short ASCII identifiers");
		}
		if (reservedKeys[key] === "reject")
			throw new ConfigurationError("responses_api_metadata contains a reserved key");
		const value = extra[key];
		if (typeof value !== "string") throw new ConfigurationError("responses_api_metadata values must be strings");
		if (Buffer.byteLength(value) > 128)
			throw new ConfigurationError("responses_api_metadata values may contain at most 128 bytes");
	}
}

function asciiJson(value: unknown): string {
	return JSON.stringify(value).replace(
		/[\x7f-\uffff]/g,
		char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

type Metadata = Readonly<Record<string, unknown>>;

interface Remote {
	path: string;
	name: string;
	url: string;
	bytes: number;
	firstOverhead: number;
}

function compareNames(a: string, b: string): number {
	// Rust string ordering follows Unicode scalar order, not UTF-16 code units.
	for (let i = 0; i < a.length && i < b.length; i++) {
		const difference = a.codePointAt(i)! - b.codePointAt(i)!;
		if (difference) return difference;
	}
	return a.length - b.length;
}

function fitRemotes(payload: Metadata, original: Metadata): Metadata | undefined {
	const workspaces = { ...original };
	const candidates: Remote[] = [];
	for (const [path, entry] of Object.entries(original)) {
		const workspace = asRecord(entry);
		const remotes = asRecord(workspace?.associated_remote_urls);
		if (!workspace || !remotes) continue;
		const entries = Object.entries(remotes);
		if (!entries.length) continue;
		const reduced = { ...workspace };
		delete reduced.associated_remote_urls;
		workspaces[path] = reduced;
		const firstOverhead = '"associated_remote_urls":{}'.length + Number(asciiJson(reduced) !== "{}");
		for (const [name, url] of entries) {
			if (typeof url !== "string") return undefined;
			const bytes = asciiJson(name).length + 1 + asciiJson(url).length;
			candidates.push({ path, name, url, bytes, firstOverhead });
		}
	}
	if (!candidates.length) return undefined;
	let remaining = MAX_TURN_METADATA_BYTES - asciiJson({ ...payload, workspaces }).length;
	if (remaining < 0) return undefined;
	candidates.sort(
		(a, b) =>
			Number(b.name === "origin") - Number(a.name === "origin") ||
			a.bytes - b.bytes ||
			compareNames(a.path, b.path) ||
			compareNames(a.name, b.name),
	);
	for (const { path, name, url, bytes, firstOverhead } of candidates) {
		const workspace = asRecord(workspaces[path])!;
		const remotes = asRecord(workspace.associated_remote_urls);
		const cost = bytes + (remotes ? 1 : firstOverhead);
		if (cost > remaining) continue;
		remaining -= cost;
		const kept: Record<string, unknown> = remotes ?? Object.create(null);
		kept[name] = url;
		if (!remotes) workspace.associated_remote_urls = kept;
	}
	return workspaces;
}

function fitPayload(payload: Metadata): { json: string; fitted?: Metadata } {
	let json = asciiJson(payload);
	if (json.length <= MAX_TURN_METADATA_BYTES) return { json };
	for (const key of ["predecessor_response_ids", "sampling_request_id"]) {
		if (payload[key] === undefined) continue;
		payload = { ...payload, [key]: undefined };
		json = asciiJson(payload);
		if (json.length <= MAX_TURN_METADATA_BYTES) return { json };
	}
	const workspaces = asRecord(payload.workspaces);
	const fitted = workspaces && fitRemotes(payload, workspaces);
	return fitted ? { json: asciiJson({ ...payload, workspaces: fitted }), fitted } : { json };
}

/** Preserve non-remote metadata even when it alone exceeds the Codex budget. */
export function boundedCodexTurnMetadata(payload: Metadata, preConnectWorkspaces?: Metadata): string {
	const { json, fitted } = fitPayload(payload);
	if (!preConnectWorkspaces || (!fitted && json.length <= MAX_TURN_METADATA_BYTES)) return json;

	// Compare both snapshots with the same frame fields; only previously sendable URLs matter.
	const original = fitPayload({
		...payload,
		workspaces: Object.keys(preConnectWorkspaces).length ? preConnectWorkspaces : undefined,
	});
	if (original.json.length <= MAX_TURN_METADATA_BYTES && json.length > MAX_TURN_METADATA_BYTES) return original.json;
	if (fitted) {
		for (const [path, workspace] of Object.entries(original.fitted ?? preConnectWorkspaces)) {
			const previous = asRecord(asRecord(workspace)?.associated_remote_urls);
			if (!previous) continue;
			const kept = asRecord(asRecord(fitted[path])?.associated_remote_urls);
			for (const [name, url] of Object.entries(previous)) {
				if (kept?.[name] !== url) return original.json;
			}
		}
	}
	return json;
}
