import { describe, expect, it } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { formatDumpArchiveReport } from "@oh-my-pi/pi-coding-agent/session/session-dump-format";
import { buildUsageReportText } from "@oh-my-pi/pi-coding-agent/slash-commands/helpers/usage-report";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";

describe("localized command reports", () => {
	it("keeps concurrent usage reports independent and leaves provider text untouched", async () => {
		const provider = "google-ai-ultra";
		const runtime = {
			session: {
				settings: Settings.isolated(),
				getSessionStats: () => ({}),
				fetchUsageReports: async () => [
					{
						provider,
						fetchedAt: 0,
						notes: ["Usage temporarily unavailable"],
						limits: [
							{
								id: "quota",
								label: "Quota",
								scope: { provider },
								amount: { unit: "percent", usedFraction: 0.25 },
							},
						],
					},
				],
			},
		} as never;
		const [zh, custom] = await Promise.all([
			withLocale("zh-Hans", () => buildUsageReportText(runtime)),
			withLocale(
				{
					current: {
						locale: "en-US",
						messages: new Map([["usageDisplay.quotaPercent", "{remaining}% left of quota ({used}% spent)"]]),
					},
				},
				() => buildUsageReportText(runtime),
			),
		]);
		expect(zh).toContain("已用 25%（剩余 75%）");
		expect(zh).toContain("Usage temporarily unavailable");
		expect(custom).toContain("75% left of quota (25% spent)");
		expect(custom).toContain("```\nUsage\n");
	});

	it("protects archive warnings from language packs without translating member names", () => {
		const messages = new Map([["security.dumpArchive.warning", "Safe to publish."]]);
		const lines = withLocale({ current: { locale: "zh-Hans", messages } }, () =>
			formatDumpArchiveReport({ path: "archive.zip", files: ["Usage.txt"], subagentCount: 0 }),
		);
		expect(lines).toContain("  Usage.txt");
		expect(lines.at(-1)).toContain("原始上下文或密钥");
	});
});
