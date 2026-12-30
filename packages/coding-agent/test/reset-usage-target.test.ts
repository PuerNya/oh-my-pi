import { describe, expect, it } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { parseResetUsageTarget } from "../src/slash-commands/helpers/reset-usage";

describe("saved-reset targets", () => {
	it("localizes only TUI errors while preserving the supplied provider and valid target values", () => {
		withLocale("zh-Hans", () => {
			expect(parseResetUsageTarget("custom-name/7", "/usage reset", true)).toEqual({
				error: "未知的重置提供商“custom-name”。请使用 anthropic、openai-codex 或 stencil。",
			});
			expect(parseResetUsageTarget("custom-name/7", "/usage reset")).toEqual({
				error: 'Unknown reset provider "custom-name". Use anthropic, openai-codex or stencil.',
			});
			expect(parseResetUsageTarget("codex/active", "/usage reset", true)).toEqual({
				provider: "openai-codex",
				account: "active",
			});
		});
	});
	it("resolves omp pass aliases to the stencil provider", () => {
		for (const alias of ["stencil", "omp", "PASS"]) {
			expect(parseResetUsageTarget(`${alias}/7`, "/usage reset")).toEqual({
				provider: "stencil",
				account: "7",
			});
		}
		expect(parseResetUsageTarget("codex/Active", "/usage reset")).toEqual({
			provider: "openai-codex",
			account: "active",
		});
	});

	it("lists every reset provider when the provider is unknown", () => {
		const parsed = parseResetUsageTarget("gemini/1", "/usage reset");
		expect(parsed).toEqual({
			error: 'Unknown reset provider "gemini". Use anthropic, openai-codex or stencil.',
		});
	});
});
