import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import {
	getKeybindings,
	KeybindingsManager,
	setKeybindings,
} from "@oh-my-pi/pi-coding-agent/config/keybindings/keybindings";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import type { SessionReport } from "../../../src/modes/view-model/overlays/session-info";
import { Settings } from "../../../src/config/settings";
import { SessionInfo } from "../../../src/ui/overlays/panels/session-info";
import { mountOverlay } from "../../helpers/overlay-terminal";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";

const restoreTheme = currentTheme();
afterAll(() => setCurrentTheme(restoreTheme));

const previousKeybindings = getKeybindings();

beforeAll(async () => {
	await Settings.init({ inMemory: true });
});

afterEach(() => {
	setKeybindings(previousKeybindings);
	vi.restoreAllMocks();
});

describe("session info overlay", () => {
	it("preserves the localized punctuation and raw path in terminal rows", () => {
		withLocale("zh-Hans", () => {
			const report: SessionReport = {
				id: "worker-1",
				file: "/a:b/09.jsonl",
				local: "/tmp/local",
				sections: () => [],
			};
			const term = mountOverlay(
				() => SessionInfo({ report, size: () => ({ columns: 68, rows: 12 }), onClose: vi.fn() }),
				{ columns: 68, rows: 12, focusKind: "col" },
			);
			try {
				const screen = term.screen().join("\n");
				expect(screen).toContain("文件： /a:b/09.jsonl");
				expect(screen).toContain("标识： worker-1");
				expect(screen).toContain("本地目录： /tmp/local");
				expect(screen).toContain("关闭");
			} finally {
				term.dispose();
			}
		});
	});

	it("scrolls long details and closes on the configured cancel key", () => {
		setKeybindings(KeybindingsManager.inMemory({ "tui.select.cancel": "ctrl+g" }));
		const onClose = vi.fn();
		const report: SessionReport = {
			id: "local",
			file: "C:\\" + "deep\\".repeat(72) + "session.jsonl",
			local: "/home/profile",
			sections: () => [
				{
					kind: "mcp",
					head: "Servers",
					rows: Array.from({ length: 20 }, (_, i) => ({ value: [{ t: `Detail ${i}` }] })),
				},
			],
		};
		const term = mountOverlay(() => SessionInfo({ report, size: () => ({ columns: 40, rows: 8 }), onClose }), {
			columns: 40,
			rows: 8,
			focusKind: "col",
		});
		try {
			const initial = term.screen().join("\n");
			term.press("down");
			term.render();
			const scrolled = term.screen().join("\n");

			expect(scrolled).not.toBe(initial);
			for (let i = 0; i < 12; i++) term.press("pageDown");
			term.render();
			expect(term.screen().join("\n")).toContain("Detail 19");
			expect(onClose).not.toHaveBeenCalled();
			term.press("ctrl+g");
			expect(onClose).toHaveBeenCalledTimes(1);
			term.press("escape");
			expect(onClose).toHaveBeenCalledTimes(2);
		} finally {
			term.dispose();
		}
	});
});
