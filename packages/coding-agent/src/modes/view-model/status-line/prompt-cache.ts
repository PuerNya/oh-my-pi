import { formatDuration, formatNumber } from "@oh-my-pi/pi-utils";
import { sanitizeStatusText } from "../chrome/shared";
import type { PromptCacheColdReason, PromptCacheReport, PromptCacheStatus, PromptCacheWarming } from "./host";
import { defineMessages, uiLocale } from "@oh-my-pi/pi-utils/i18n";
import messages from "./prompt-cache.messages.json" with { type: "json" };

const t = defineMessages(messages);

/** One `label: value` line of the prompt-cache details. */
export interface PromptCacheDetailRow {
	label: string;
	value: string;
	tone?: "warning";
}

function sameDay(at: number, nowMs: number): boolean {
	return new Date(at).toDateString() === new Date(nowMs).toDateString();
}

/** `4:53 PM` on `nowMs`'s local day; `Oct 17, 5:12 PM` on any other, which a bare clock time would misdate. */
function when(at: number, nowMs: number): string {
	return sameDay(at, nowMs)
		? new Date(at).toLocaleTimeString(uiLocale(), { hour: "numeric", minute: "2-digit" })
		: new Date(at).toLocaleString(uiLocale(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** ` (in 41 min)` / ` (3 h ago)` / ` (12 days ago)`. */
function relative(at: number, nowMs: number): string {
	const minutes = Math.round(Math.abs(at - nowMs) / 60_000);
	if (minutes === 0) return at >= nowMs ? t("status.promptCache.soon") : t("status.promptCache.now");
	const span =
		minutes < 60
			? t("status.promptCache.minutes", { minutes })
			: minutes < 48 * 60
				? t("status.promptCache.hours", { hours: Math.round(minutes / 60) })
				: t("status.promptCache.days", { days: Math.round(minutes / (24 * 60)) });
	return at >= nowMs ? t("status.promptCache.future", { span }) : t("status.promptCache.past", { span });
}

/**
 * Why the next message re-sends the prefix, as one phrase. With `nowMs` an expiry says when; the hover card
 * omits it, since the terminal shows the card later without repainting it.
 */
function coldReasonText(reason: PromptCacheColdReason, nowMs?: number): string {
	switch (reason.kind) {
		case "expired":
			if (nowMs === undefined) return t("status.promptCache.expired");
			return t("status.promptCache.expiredAt", {
				time: sameDay(reason.at, nowMs)
					? t("status.promptCache.today", { time: when(reason.at, nowMs) })
					: when(reason.at, nowMs),
				relativeTime: relative(reason.at, nowMs),
			});
		case "refresh-missed":
			return t("status.promptCache.missed");
		case "model":
			return t("status.promptCache.model", {
				from: sanitizeStatusText(reason.from),
				to: sanitizeStatusText(reason.to),
			});
		case "thinking":
			return t("status.promptCache.thinking", {
				from: sanitizeStatusText(reason.from),
				to: sanitizeStatusText(reason.to),
			});
		case "tools":
			return t("status.promptCache.tools");
		case "system-prompt":
			return t("status.promptCache.system");
		case "retention":
			return t("status.promptCache.retention");
		case "compaction":
			return t("status.promptCache.compact");
	}
}

function warmingText(warming: PromptCacheWarming, nowMs: number): string {
	switch (warming.state) {
		case "scheduled": {
			const next =
				warming.nextWarmAt === undefined
					? t("status.promptCache.scheduled")
					: t("status.promptCache.refreshAt", { time: when(warming.nextWarmAt, nowMs) });
			return warming.stopsAt === undefined
				? next
				: t("status.promptCache.until", { next, time: when(warming.stopsAt, nowMs) });
		}
		case "refreshing":
			return t("status.promptCache.refreshing");
		case "inactive": {
			const reason = warming.reason === undefined ? "" : sanitizeStatusText(warming.reason);
			return reason ? t("status.promptCache.offReason", { reason }) : t("status.promptCache.off");
		}
	}
}

/**
 * What the next message re-sends uncached. A lapsed entry, a missed refresh, another
 * model or another tool set (the first cached block) leaves nothing to read. Any
 * other change keeps the cached blocks ahead of it (tools, then the system prompt),
 * whose share omp cannot see, so the whole prompt is only the most it re-sends.
 */
function resendText(status: PromptCacheStatus): string {
	const tokens = `~${formatNumber(status.nextTokens)}`;
	switch (status.reason?.kind) {
		case "expired":
		case "refresh-missed":
		case "model":
		case "tools":
			return t("status.promptCache.resend", { tokens });
		default:
			return t("status.promptCache.resendMax", { tokens });
	}
}

function cachedReads(status: PromptCacheStatus): number {
	return Math.min(status.cachedTokens, status.nextTokens);
}

/** `read ~300K of ~310K from cache`; a miss reads a plain `0`, which is exact. */
function reportText({ cachedTokens, promptTokens }: PromptCacheReport): string {
	const read = cachedTokens === 0 ? "0" : `~${formatNumber(cachedTokens)}`;
	return t("status.promptCache.report", { read, total: formatNumber(promptTokens) });
}

/** The three states of the `cache` marker. */
export type PromptCacheLook = "cached" | "uncached" | "unverified";

/** Whether `status` is decided by a known invalidation or a tracked lifetime rather than the last reply's report. */
function knownState(status: PromptCacheStatus): boolean {
	return status.reason !== undefined || status.expiresAt !== undefined;
}

/** Show known invalidations and tracked expiry first; otherwise show the last reply's cache read, if reported. */
export function promptCacheLook(status: PromptCacheStatus): PromptCacheLook {
	if (knownState(status)) return status.state === "warm" ? "cached" : "uncached";
	if (!status.lastReply) return "unverified";
	return status.lastReply.cachedTokens > 0 ? "cached" : "uncached";
}

/** The hover card's cache state and next-message estimate, without relative times that could go stale. */
export function promptCacheBrief(status: PromptCacheStatus, nowMs: number): readonly [string, string] {
	if (status.state === "cold" && knownState(status)) {
		const why = status.reason ? ` — ${coldReasonText(status.reason)}` : "";
		return [t("status.promptCache.notCached", { why }), t("status.promptCache.send", { action: resendText(status) })];
	}
	// Without a tracked lifetime or a known invalidation only the next reply says what it read.
	if (status.expiresAt === undefined) {
		const head = status.lastReply
			? t("status.promptCache.lastReport", { report: reportText(status.lastReply) })
			: t("status.promptCache.unknown");
		return [head, t("status.promptCache.unknownRead", { tokens: formatNumber(status.nextTokens) })];
	}
	const cached = status.inferred ? t("status.promptCache.likely") : t("status.promptCache.cached");
	return [
		t("status.promptCache.cachedUntil", { state: cached, time: when(status.expiresAt, nowMs) }),
		t("status.promptCache.read", { tokens: formatNumber(cachedReads(status)) }),
	];
}

/** The `/session` rows, in display order; times say how long ago or ahead of `nowMs` they are. */
export function promptCacheDetails(status: PromptCacheStatus, nowMs: number): PromptCacheDetailRow[] {
	const { expiresAt, ttlMs, lastReply } = status;
	const untracked = expiresAt === undefined;
	const tier: PromptCacheDetailRow = {
		label: t("status.promptCache.tier"),
		value: ttlMs === undefined ? t("status.promptCache.untracked") : formatDuration(ttlMs),
	};
	const warming: PromptCacheDetailRow[] = status.warming
		? [{ label: t("status.promptCache.warming"), value: warmingText(status.warming, nowMs) }]
		: [];
	// Without a tracked lifetime the last reply is the only evidence, so it is always listed.
	const lastReplyRows: PromptCacheDetailRow[] = lastReply
		? [
				{
					label: t("status.promptCache.last"),
					value: reportText(lastReply),
					...(untracked && lastReply.cachedTokens === 0 ? { tone: "warning" as const } : {}),
				},
			]
		: untracked
			? [{ label: t("status.promptCache.last"), value: t("status.promptCache.unavailable") }]
			: [];
	if (status.state === "cold" && knownState(status)) {
		return [
			{ label: t("status.promptCache.state"), value: t("status.promptCache.cold"), tone: "warning" },
			...(status.reason
				? [
						{
							label: t("status.promptCache.why"),
							value: coldReasonText(status.reason, nowMs),
							tone: "warning" as const,
						},
					]
				: []),
			...lastReplyRows,
			tier,
			...warming,
			{
				label: t("status.promptCache.next"),
				value: t("status.promptCache.uncached", { action: resendText(status) }),
			},
		];
	}
	if (untracked) {
		const look = promptCacheLook(status);
		return [
			look === "uncached"
				? { label: t("status.promptCache.state"), value: t("status.promptCache.miss"), tone: "warning" }
				: {
						label: t("status.promptCache.state"),
						value: look === "cached" ? t("status.promptCache.hit") : t("status.promptCache.unverified"),
					},
			...lastReplyRows,
			{ label: t("status.promptCache.expires"), value: t("status.promptCache.provider") },
			tier,
			...warming,
			{
				label: t("status.promptCache.next"),
				value: t("status.promptCache.unknownNext", { tokens: formatNumber(status.nextTokens) }),
			},
		];
	}
	const reads = cachedReads(status);
	return [
		{
			label: t("status.promptCache.state"),
			value: status.inferred ? t("status.promptCache.likely") : t("status.promptCache.cached"),
		},
		...lastReplyRows,
		{ label: t("status.promptCache.expires"), value: `${when(expiresAt, nowMs)}${relative(expiresAt, nowMs)}` },
		tier,
		...warming,
		{
			label: t("status.promptCache.next"),
			value: t("status.promptCache.nextRead", {
				read: formatNumber(reads),
				sent: formatNumber(status.nextTokens - reads),
			}),
		},
	];
}
