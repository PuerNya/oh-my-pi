import { expect, it } from "bun:test";
import { signal } from "@oh-my-pi/pi-tui";
import { type LanguageScope, withLocale } from "@oh-my-pi/pi-utils/i18n";
import { formatTruncationMetaNotice } from "../../../src/ui/tools/card-text";
import { bashPresenter } from "../../../src/ui/tools/bash";
import { writePresenter } from "../../../src/ui/tools/write";
import { ToolCall } from "../../../src/ui/transcript/tool-block";
import { toolText } from "../../helpers/tool-text";

it("redraws a streamed command across locales, partial output and completion without translating its arguments", () => {
	const revision = signal(0);
	const scope: LanguageScope = { current: { locale: "en-US" }, track: revision };
	withLocale(scope, () => {
		const call = new ToolCall({
			id: "build",
			name: "bash",
			label: "Bash",
			presenter: bashPresenter,
			shellVisualization: false,
		});
		try {
			call.updateArgs({ command: "bash" });
			expect(call.view()?.head).toMatchObject({ title: "Bash", command: "bash" });
			const args = { name: "Bash helper", command: "bash build.sh", i: "Building Bash" };
			call.updateArgs(args);
			call.setExecutionStarted();
			expect(call.view()?.head?.title).toBe("Bash · Bash helper");
			scope.current = { locale: "zh-Hans" };
			revision.set(1);
			const head = { title: "命令行 · Bash helper", command: args.command, target: args.i };
			expect(call.view()?.head).toMatchObject(head);
			const result = { content: [{ type: "text" as const, text: "Bash output" }], details: {} };
			call.updateResult(result, true);
			expect(call.status()).toBe("running");
			expect(call.view()?.head).toMatchObject(head);
			call.updateResult(result, false);
			expect(call.view()?.head).toMatchObject(head);
			scope.current = { locale: "fr", messages: new Map([["toolCard.bash", "Terminal"]]) };
			revision.set(2);
			expect(call.view()?.head?.title).toBe("Terminal · Bash helper");
			expect(call.name).toBe("bash");
		} finally {
			call.dispose();
		}
	});
});

it("localizes the running detail when a presenter has no target yet", () => {
	withLocale("zh-Hans", () => {
		const call = new ToolCall({ id: "pending-write", name: "write", presenter: writePresenter });
		try {
			call.setExecutionStarted();
			expect(call.activity()).toEqual({ label: "写入", detail: "运行中" });
			call.updateArgs({ path: "Bash.txt" });
			expect(call.activity()).toEqual({ label: "写入", detail: "Bash.txt" });
		} finally {
			call.dispose();
		}
	});
});

it("recognizes the original grep empty-result sentinel in both locales without translating the query", () => {
	const render = () =>
		toolText({
			name: "grep",
			args: { pattern: "Unknown error" },
			result: { content: [{ type: "text", text: "No matches found" }], details: {} },
		});
	const zh = withLocale("zh-Hans", render);
	expect(zh).toContain("未找到匹配项");
	expect(withLocale("en-US", render)).toContain("No matches found");
	const detailed = withLocale("zh-Hans", () =>
		toolText({
			name: "grep",
			args: { pattern: "Unknown error" },
			result: { content: [], details: { fileCount: 0, matchCount: 0 } },
		}),
	);
	expect(detailed).toContain("Unknown error");
	expect(detailed).toContain("0 个匹配项");
});

it("keeps the continuation selector and spill URL in localized read notices", () => {
	const render = () =>
		formatTruncationMetaNotice({
			direction: "head",
			truncatedBy: "lines",
			totalLines: 30,
			outputLines: 8,
			totalBytes: 300,
			outputBytes: 80,
			shownRange: { start: 1, end: 8 },
			nextOffset: 9,
			artifactId: "7",
		});
	expect(withLocale("zh-Hans", render)).toBe(
		"共 30 行，显示第 1-8 行。使用 :9- 继续读取。读取 local://7.log 查看完整输出",
	);
	expect(withLocale("en-US", render)).toBe(
		"Showing lines 1-8 of 30. Use :9- to continue. Read local://7.log for full output",
	);
});
