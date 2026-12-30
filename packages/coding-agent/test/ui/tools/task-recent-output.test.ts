import { expect, test } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import type { AgentProgress } from "../../../src/task/task-details";
import { retryStatusText } from "../../../src/session/retry-display";
import { progressRows, type Line, type RowContext } from "../../../src/ui/tools/task/rows";

const cx: RowContext = {
	glyph: () => "",
	expandKey: () => "ctrl+o",
	expanded: true,
	nowMs: 0,
	frozen: false,
};

function progress(recentOutput: string[]): AgentProgress {
	return {
		index: 0,
		id: "Anna",
		agent: "task",
		agentSource: "bundled",
		status: "running",
		task: "inspect output",
		recentTools: [],
		recentOutput,
		toolCount: 0,
		requests: 0,
		tokens: 0,
		cost: 0,
		durationMs: 0,
	};
}

function cardText(lines: readonly Line[]): string {
	return lines.map(line => line.map(part => part.t).join("")).join("\n");
}

test("nested tool labels follow the locale without translating the command or tool key", () => {
	const agent = progress([]);
	agent.currentTool = "bash";
	agent.currentToolArgs = "bash build.sh";
	const render = () => cardText(progressRows(cx, agent, [], [], 120));
	expect(withLocale("zh-Hans", render)).toContain("命令行: bash build.sh");
	expect(withLocale("en-US", render)).toContain("bash: bash build.sh");
	agent.recentTools.push({ tool: agent.currentTool, args: agent.currentToolArgs, endMs: 0 });
	delete agent.currentTool;
	delete agent.currentToolArgs;
	expect(withLocale("zh-Hans", render)).toContain("命令行: bash build.sh");
});

test("a retry uses the original deadline and hides the previous tool and diagnostics on a frozen card", () => {
	const agent = progress([]);
	agent.currentTool = "stale-tool";
	agent.retryState = {
		attempt: 8,
		maxAttempts: 10,
		startedAtMs: 0,
		delayMs: 90000,
		errorMessage: "private-diagnostic",
		progress: { phase: "waiting", completed: 2, deadline: 10000, source: "provider" },
	};
	const live = cardText(progressRows({ ...cx, nowMs: 5000 }, agent, [], [], 120));
	const expected = retryStatusText({ phase: "waiting", completed: 2, deadline: 10000, source: "provider" }, 5000);
	expect(live).toContain(expected);
	expect(live).not.toContain("private-diagnostic");
	expect(live).not.toContain("stale-tool");
	const frozen = cardText(progressRows({ ...cx, frozen: true }, agent, [], [], 120));
	expect(frozen).not.toContain(retryStatusText(agent.retryState.progress!, 0));
	expect(frozen).not.toContain("private-diagnostic");
});

test("recent output keeps real bracketed assistant lines", () => {
	// recentOutput is assistant text verbatim, newest first; these are not runner notices.
	const text = cardText(
		progressRows(
			cx,
			progress([
				"[Showing lines 1-4 of 9. Use offset=5 to continue.]",
				"[exit code 0]",
				"[took 2.5s]",
				"Checked the failing cases.",
			]),
			[],
			[],
			120,
		),
	);
	expect(text).toContain("Checked the failing cases.");
	expect(text).toContain("[took 2.5s]");
	expect(text).toContain("[exit code 0]");
	expect(text).toContain("[Showing lines 1-4 of 9. Use offset=5 to continue.]");
});
