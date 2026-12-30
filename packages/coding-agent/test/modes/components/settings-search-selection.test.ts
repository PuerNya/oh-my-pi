import { afterAll, describe, expect, it } from "bun:test";
import { createSettingsHost } from "@oh-my-pi/pi-coding-agent/config/settings-ui";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { TestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { settingsScreen, setupSettingsWindow } from "../../helpers/settings-window";

const restoreTheme = currentTheme();
afterAll(() => setCurrentTheme(restoreTheme));

/** The row the cursor is on: the only screen row carrying the `❯` cursor. */
function selectedRow(term: TestTerminal): string {
	return (
		settingsScreen(term)
			.split("\n")
			.find(line => line.includes("❯")) ?? ""
	);
}

/** The tab drawn on the selection band: the only strong tab with a band behind it. */
function highlightedTab(term: TestTerminal): string {
	const rows = term.fullscreen() ?? term.screen();
	for (const row of rows) {
		const strong = /\u001b\[1m\u001b\[48;[0-9;]*m(.*?)\u001b\[22m/s.exec(row);
		if (strong) return Bun.stripANSI(strong[1]!).trim();
	}
	return "";
}

describe("settings search selection", () => {
	const mountSettingsWindow = setupSettingsWindow();

	function composerWindow() {
		const entry = (path: string, tab: "appearance" | "interaction", label: string) => ({
			path,
			type: "boolean" as const,
			defaultValue: false,
			ui: { tab, label, description: "" },
		});
		return mountSettingsWindow({
			context: {
				settings: {
					...createSettingsHost(),
					entries: [
						entry("compact", "interaction", "C"),
						entry("composer", "appearance", "Composer"),
						entry("preview", "interaction", "Preview composer"),
					],
					get: () => false,
				},
			},
		});
	}

	it("keeps the last match and highlights its tab as the previous selection drops out", () => {
		const term = composerWindow();
		term.type("c");
		expect(selectedRow(term)).toContain("C");
		term.type("omposer");
		expect(selectedRow(term)).toContain("Preview composer");
		expect(highlightedTab(term)).toContain("Interaction");
	});

	it("clamps a row that a longer query drops to its previous index, not the first row", () => {
		const term = mountSettingsWindow();
		term.type("comp");
		expect(selectedRow(term)).toContain("Omit Thinking summaries");
		// `Omit Thinking summaries` leaves the `compo` results; the released rule
		// falls to its previous (last) index instead of restarting at the top.
		term.type("o");
		expect(selectedRow(term)).toContain("Cache Bridge Compaction Tokens");
		expect(highlightedTab(term)).toContain("Providers");
	});

	it("keeps the selected row when deleting a character, while it still matches", () => {
		const term = composerWindow();
		term.type("composer");
		const before = selectedRow(term);
		expect(before).toContain("Preview composer");
		term.press("backspace");
		expect(selectedRow(term)).toBe(before);
		expect(highlightedTab(term)).toContain("Interaction");
	});

	it("selects nothing and highlights no tab when the query has no matches", () => {
		const term = mountSettingsWindow();
		term.type("composerzzz");
		expect(selectedRow(term)).toBe("");
		expect(highlightedTab(term)).toBe("");
		expect(settingsScreen(term)).toContain("No matching settings");
	});
});
