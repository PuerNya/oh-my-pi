import { expect, test } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { toolCallSummary } from "../src/modes/view-model/overlays/agent-activity";
import type { SingleResult } from "../src/task/task-details";
import { resultRows, type RowContext } from "../src/ui/tools/task/rows";

test("activity localizes fallback summaries but not model intent", () => {
	withLocale("zh-Hans", () => {
		expect(toolCallSummary("read", {}).summary).toBe("读取资源");
		expect(toolCallSummary("read", { i: "Read resource" })).toEqual({
			summary: "Read resource",
			summaryIsToolIntent: true,
		});
		withLocale("en-US", () => expect(toolCallSummary("read", {}).summary).toBe("Read resource"));
		expect(toolCallSummary("read", {}).summary).toBe("读取资源");
	});
});

test("settled tasks lead with the description and retain the addressable agent handle when wrapped", () => {
	const context: RowContext = {
		glyph: () => "·",
		expandKey: () => "ctrl+o",
		expanded: false,
		frozen: false,
		nowMs: 1,
	};
	const result: SingleResult = {
		index: 0,
		id: "ToolCards",
		agent: "worker",
		agentSource: "bundled",
		task: "Inspect tool cards",
		description: "检查工具卡片在窄屏下的显示效果",
		exitCode: 0,
		output: "ok",
		stderr: "",
		truncated: false,
		durationMs: 1,
		tokens: 0,
		requests: 1,
	};
	withLocale("zh-Hans", () => {
		for (const width of [26, 120]) {
			const spans = resultRows(context, result, [], [], width).flat();
			const text = spans.map(span => span.t).join("");
			expect(text).toContain("检查工具卡片");
			expect(text.indexOf("检查工具卡片")).toBeLessThan(text.indexOf(result.id));
			expect(spans.find(span => span.agent === result.id)?.t).toBe(result.id);
			expect(text).toContain("已完成");
		}
	});
});
