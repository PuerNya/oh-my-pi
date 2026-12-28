import { CODEX_BASE_URL } from "@oh-my-pi/pi-catalog/wire/codex";

export const CODEX_COMPATIBLE_BASE_URL = `${CODEX_BASE_URL}/codex`;

/** Like codex-client's url_for_path, treat the entire configured path as the provider prefix. */
export function resolveCodexResponsesUrl(baseUrl: string | undefined): string {
	const base = baseUrl?.trim() || CODEX_COMPATIBLE_BASE_URL;
	return `${base.replace(/\/+$/, "")}/responses`;
}
