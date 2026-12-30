/** @jsxImportSource @oh-my-pi/pi-tui */
import { expect, test } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { reportSheetView } from "../../../../src/modes/controllers/command-views";
import { nativeShell } from "../../../helpers/native-shell";
import type { ContextViewData } from "../../../../src/session/context-view-model";
import { ContextViewer, ContextViewerModel } from "../../../../src/ui/overlays/panels/context-viewer";

process.env.TZ = "UTC";

function fixture(window = 200_000): unknown {
	const output = {
		id: "tool-output",
		label: "Tool Output",
		tokens: 30000,
		entries: [
			{
				id: "result/0",
				label: "read result",
				tokens: 20000,
				timestamp: 0,
				callId: "call-123",
				text:
					Array.from({ length: 100 }, (_, index) => `line ${index}\t${"long ".repeat(30)}`).join("\n") +
					"\ncontext-output-tail",
			},
			{ id: "result/1", label: "bash result ünïcödé", tokens: 10000, text: "short result", timestamp: 60_000 },
			{ id: "result/2", label: "empty", tokens: 1, text: "" },
		],
	} as { id: string; label: string; tokens: number; entries: unknown[]; children?: unknown[] };
	output.children = [
		{ ...output, key: "tool-output/read", label: "read", entries: output.entries.slice(0, 1), tokens: 20000 },
		{ ...output, key: "tool-output/bash", label: "bash", entries: output.entries.slice(1), tokens: 10000 },
	];
	return {
		breakdown: {
			model: { name: "Claude ✦", id: "claude" },
			contextWindow: window,
			categories: [],
			thresholdTokens: 180000,
			snapcompact: {
				visionCapable: true,
				savedTokens: 6000,
				systemPrompt: {
					applied: true,
					textTokens: 10000,
					imageTokens: 4000,
					frames: 2,
					savedTokens: 6000,
					scope: "all",
				},
			},
			usedTokens: 85000,
			freeTokens: 95000,
			autoCompactBufferTokens: 20000,
		},
		notices: ["A snapshot notice that is long enough to wrap in the legend column at narrow widths."],
		categories: [
			{
				id: "system-prompt",
				label: "System Prompt",
				tokens: 20000,
				entries: [{ id: "system/0", label: "system block", tokens: 20000, text: "entire system source" }],
			},
			{
				id: "skills",
				label: "Skills",
				tokens: 10000,
				entries: [{ id: "skill/0", label: "fixture skill", tokens: 10000, text: "skill hint" }],
			},
			{ id: "custom-tools", label: "Custom Tools", tokens: 0, entries: [] },
			{
				id: "user-messages",
				label: "User / Developer Messages",
				tokens: 10000,
				entries: [{ id: "user/0", label: "user", tokens: 10000, text: "question" }],
			},
			output,
		],
	};
}

const viewer = () =>
	new ContextViewerModel(
		fixture() as ContextViewData,
		() => 24,
		() => {},
	);

test("the exact compaction threshold and budget action follow the viewer locale without renaming tools", () => {
	const source = viewer().data;
	const data: ContextViewData = {
		...source,
		breakdown: { ...source.breakdown, usedTokens: 180000 },
		codexBudget: { inputItems: 8, maxMessages: 8, requests: 3, maxRequests: 4, nextAction: "compact" },
	};
	const open = () =>
		new ContextViewerModel(
			data,
			() => 24,
			() => {},
		);
	withLocale("zh-Hans", () => {
		const model = open();
		expect(model.summary()).toContain("已超过自动压缩阈值 90%");
		expect(model.summary()).toContain("输入项：8/8 · 请求：3/4 · 待执行：压缩");
		expect(model.rows.find(row => row.key === "tool-output")?.label).toBe("工具输出");
		expect(model.rows.find(row => row.key === "tool-output/read")?.label).toBe("read");
	});
	withLocale("en", () => {
		const model = open();
		expect(model.summary()).toContain("Past auto-compaction at 90%");
		expect(model.rows.find(row => row.key === "tool-output")?.label).toBe("Tool Output");
	});
});

test("activating a category and an entry in the shell opens it; arrow and page keys scroll it natively", async () => {
	await using ui = await nativeShell();
	ui.send({ ev: "features", features: ["aside", "settle", "scroll"] });
	const model = viewer();
	// As `/context` shows it: a focused sheet taking the viewer's keys.
	ui.shell.overlays.show(
		() => reportSheetView(<ContextViewer model={model} />, { page: false, onKey: key => model.key(key.id) }),
		{ focus: root => root },
	);
	const sf = ui.sf;
	ui.send({ ev: "activate", sf, id: ui.node("list", "categories").id, item: ui.node("item", "tool-output").id });
	expect(model.state).toBe("category");
	ui.send({ ev: "action", sf, id: ui.node("col", "result%2F1").id, act: "open-entry" });
	expect(model.state).toBe("entry");
	expect(model.entry?.label).toBe("bash result ünïcödé");
	for (const key of ["\x1b[B", "\x1b[B", "\x1b[6~", "\x1b[A", "\x1b[5~"]) ui.type(key);
	const scrolls = ui.scrolls();
	expect(scrolls.map(([, by]) => by)).toEqual(["line-down", "line-down", "page-down", "line-up", "page-up"]);
	expect(new Set(scrolls.map(([id]) => id)).size).toBe(1);
});

test("shows input and generation pressure separately from the token meter", () => {
	const model = new ContextViewerModel(
		{
			...(fixture() as ContextViewData),
			codexBudget: { inputItems: 18, maxMessages: 40, requests: 6, maxRequests: 6, nextAction: "rotate" },
		},
		() => 24,
		() => {},
	);
	const term = createTestTerminal(() => ({ layer: <ContextViewer model={model} /> }), { columns: 80, rows: 24 });
	term.backend.renderNow();
	const overview = term.screen().join("\n");
	expect(overview).toContain("18/40");
	expect(overview).toContain("6/6");
	expect(overview).toContain("rotate");
});

test("arrow and page keys scroll an open entry's full content in a terminal", () => {
	const model = viewer();
	const term = createTestTerminal(() => ({ layer: <ContextViewer model={model} /> }), {
		columns: 80,
		rows: 24,
		onKey: key => model.key(key.id),
	});
	model.overviewKey = "tool-output";
	model.activate();
	model.entryId = "result/0";
	model.activate();
	model.touch();
	term.backend.renderNow();
	expect(model.state).toBe("entry");
	const top = term.screen();
	term.press("down");
	expect(term.screen()).not.toEqual(top);
	term.press("up");
	expect(term.screen()).toEqual(top);
	term.press("pageDown");
	expect(term.screen()).not.toEqual(top);
});
