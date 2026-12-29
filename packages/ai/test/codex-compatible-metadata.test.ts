import { describe, expect, it } from "bun:test";
import {
	boundedCodexTurnMetadata,
	isReservedCodexMetadataKey,
	validateCodexExtraMetadata,
} from "@oh-my-pi/pi-ai/providers/codex-compatible-metadata";

describe("Codex extra metadata", () => {
	it("counts legacy entries before filtering and enforces UTF-8 byte limits", () => {
		const key = `A9_.-${"a".repeat(59)}`;
		const value = "é".repeat(64);
		const extra = Object.freeze({
			...Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`key${i}`, ""])),
			[key]: value,
			window_number: "ignored",
		});
		validateCodexExtraMetadata(extra);
		expect(Object.keys(extra).filter(name => !isReservedCodexMetadataKey(name))).toContain(key);
		expect(() => validateCodexExtraMetadata({ ...extra, last: "" })).toThrow(/16 entries/);
		expect(() => validateCodexExtraMetadata({ [`${key}a`]: "" })).toThrow(/ASCII identifiers/);
		expect(() => validateCodexExtraMetadata({ analytics_enabled: `${value}a` })).toThrow(
			/^responses_api_metadata values may contain at most 128 bytes$/,
		);
	});

	it("requires a leading ASCII letter and only identifier punctuation", () => {
		for (const key of ["", "_a", "9a", "a/b", "a b", "aé", "a\n"]) {
			expect(() => validateCodexExtraMetadata({ [key]: "" })).toThrow(/ASCII identifiers/);
		}
	});

	it("distinguishes rejected core fields from accepted but filtered fields", () => {
		for (const key of [
			"turn_id",
			"x-codex-turn-metadata",
			"guardian_credits_requested",
			"code_mode_tool_names",
			"tool_namespaces_info",
			"history_ingest_requested",
			"workspaces",
		]) {
			expect(() => validateCodexExtraMetadata({ [key]: "private" })).toThrow(
				/^responses_api_metadata contains a reserved key$/,
			);
		}
		const extra = Object.freeze({
			sampling_request_id: "a",
			predecessor_response_ids: "b",
			ws_request_header_oai_client_session: "c",
			guardian_recorded_items: "d",
			window_number: "e",
			forked_from_ordinal_exclusive: "f",
			analytics_enabled: "g",
			model: "h",
			originator: "i",
			reasoning_effort: "j",
			constructor: "keep",
		});
		validateCodexExtraMetadata(extra);
		expect(Object.keys(extra).filter(key => !isReservedCodexMetadataKey(key))).toEqual(["constructor"]);
	});
});

function paddingFor(fields: Record<string, unknown>): string {
	const empty = JSON.stringify({ ...fields, padding: "" });
	return "x".repeat(8096 - empty.length);
}

describe("Codex turn metadata budget", () => {
	it("counts escaped UTF-16 units and drops whole predecessor lists before sampling IDs", () => {
		const fields = { sampling_request_id: "sample", predecessor_response_ids: ["one", "two"] };
		const padding = `${paddingFor(fields).slice(18)}界𐐀`;
		const exact = boundedCodexTurnMetadata({ ...fields, padding });
		expect(exact).toHaveLength(8096);
		expect(exact).toContain("\\u754c\\ud801\\udc00");
		expect(JSON.parse(exact)).toEqual({ ...fields, padding });
		const overflow = Object.freeze({ ...fields, padding: `${padding}x` });
		expect(JSON.parse(boundedCodexTurnMetadata(overflow))).toEqual({
			sampling_request_id: "sample",
			padding: overflow.padding,
		});
		const withoutIds = { padding: paddingFor({}) };
		expect(JSON.parse(boundedCodexTurnMetadata({ ...fields, ...withoutIds }))).toEqual(withoutIds);
	});

	it("fits complete origins before shorter remotes and preserves empty maps without mutating input", () => {
		const origin = "https://example.org/project";
		const empty = Object.freeze({ associated_remote_urls: Object.freeze({}) });
		const workspaces = { a: { associated_remote_urls: { origin } }, b: { head: "main" }, c: empty };
		const padding = paddingFor({ workspaces });
		const input = Object.freeze({
			a: Object.freeze({ associated_remote_urls: Object.freeze({ z: "short", origin }) }),
			b: Object.freeze({ head: "main", associated_remote_urls: Object.freeze({ origin }) }),
			c: empty,
		});
		const exact = boundedCodexTurnMetadata({ workspaces: input, padding, sampling_request_id: "sample" });
		expect(exact).toHaveLength(8096);
		expect(JSON.parse(exact)).toEqual({ workspaces, padding });
		const shorter = boundedCodexTurnMetadata({ workspaces: input, padding: `${padding}x` });
		expect(JSON.parse(shorter).workspaces).toEqual({ ...workspaces, a: { associated_remote_urls: { z: "short" } } });
	});

	it("charges a single separator for subsequent remotes and breaks equal-size ties by name", () => {
		const kept = { workspaces: { a: { head: "main", associated_remote_urls: { a: "one", b: "two" } } } };
		const padding = paddingFor(kept);
		const workspaces = { a: { head: "main", associated_remote_urls: { c: "xyz", b: "two", a: "one" } } };
		expect(JSON.parse(boundedCodexTurnMetadata({ workspaces, padding }))).toEqual({ ...kept, padding });
	});

	it("retains the original snapshot only when an update displaces a previously sendable URL", () => {
		const original = { a: { associated_remote_urls: { origin: "https://example.org/previous" } } };
		const padding = paddingFor({ workspaces: original });
		const updated = { a: { ...original.a, head: "main" } };
		expect(JSON.parse(boundedCodexTurnMetadata({ workspaces: updated, padding }, original))).toEqual({
			workspaces: original,
			padding,
		});
		const over = `${padding}x`;
		expect(JSON.parse(boundedCodexTurnMetadata({ workspaces: updated, padding: over }, original))).toEqual({
			workspaces: { a: { head: "main" } },
			padding: over,
		});
	});

	it("does not discard the original workspace when non-remote fields alone exceed the budget", () => {
		const workspaces = { a: { associated_remote_urls: { origin: "https://example.org/project" } } };
		const payload = { padding: `${paddingFor({})}x`, workspaces };
		expect(JSON.parse(boundedCodexTurnMetadata({ ...payload, sampling_request_id: "sample" }))).toEqual(payload);
	});
});
