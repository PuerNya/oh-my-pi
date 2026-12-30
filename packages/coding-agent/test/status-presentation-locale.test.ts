import { describe, expect, it } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import type { PromptCacheStatus } from "../src/modes/view-model/status-line/host";
import { promptCacheBrief, promptCacheDetails } from "../src/modes/view-model/status-line/prompt-cache";
import { compactionLabel as storedLabel } from "../src/session/compaction/labels";
import { compactionLabel } from "../src/ui/status/compaction";
import { formatTurnUsage } from "../src/ui/transcript/messages/assistant-message";

describe("status presentation locale", () => {
	it("distinguishes a known invalidation from an unverified cache and preserves model identifiers", () => {
		const cache: PromptCacheStatus = {
			state: "cold",
			inferred: false,
			tier: "short",
			touchedAt: 0,
			cachedTokens: 40,
			nextTokens: 60,
		};
		withLocale("zh-Hans", () => {
			expect(promptCacheBrief(cache, 0)[0]).toContain("缓存未确认");
			cache.reason = { kind: "model", from: "model-{to}", to: "model-B" };
			expect(promptCacheBrief(cache, 0)).toEqual([
				"未缓存 — 模型已变更：model-{to} → model-B",
				"下一条消息将重新发送 ~60 个词元",
			]);
			expect(promptCacheDetails(cache, 0)).toContainEqual({
				label: "未缓存原因",
				value: "模型已变更：model-{to} → model-B",
				tone: "warning",
			});
		});
		withLocale("en-US", () => {
			expect(promptCacheBrief(cache, 0)[0]).toBe("Not cached — model changed: model-{to} → model-B");
		});
	});

	it("localizes compaction phases and triggers only for the terminal", () => {
		withLocale("zh-Hans", () => {
			expect(compactionLabel("handoff", "running", undefined, "idle-timer")).toBe("正在交接会话 · 空闲时");
			expect(compactionLabel("unknown-method", "done")).toBe("已压缩");
			expect(storedLabel("handoff", "running", undefined, "idle-timer")).toBe("Handing off · while idle");
		});
	});

	it("shows the selected turn totals and exact token breakdown in the current locale", () => {
		const usage = () => formatTurnUsage({ input: 35, output: 7, cost: 1, elapsedMs: 1000 }, new Set(["turn.tokens"]));
		expect(withLocale("zh-Hans", usage)).toEqual({
			text: "本轮 42 词元",
			title: "本轮：42 个词元（输入 35 · 输出 7）",
		});
		expect(withLocale("en-US", usage)).toEqual({
			text: "42 tok this turn",
			title: "This turn: 42 tokens (35 in · 7 out)",
		});
	});
});
