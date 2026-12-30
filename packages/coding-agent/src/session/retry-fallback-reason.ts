import type { AssistantMessage, ModelUsageHealth } from "@oh-my-pi/pi-ai";
import { formatDuration, sanitizeText } from "@oh-my-pi/pi-utils";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { englishMessages } from "@oh-my-pi/pi-utils/locale";
import messages from "./retry-fallback-reason.messages.json" with { type: "json" };
import { PREVIEW_LIMITS, previewLine, TRUNCATE_LENGTHS } from "../utils/render-utils";
import type { PreferredModel } from "./retry-fallback-chains";
import type { ModelFallbackCause } from "./session-entries";

const t = defineMessages(messages);
const original = englishMessages(messages);

/** A fallback cause before the switch adds the model it leaves. */
export type RetryFallbackCause = Omit<ModelFallbackCause, "from">;

/** Why a failed turn moves the session off its model: a turn the agent loop stopped itself, or a failed request. */
export function failedTurnFallbackCause(message: AssistantMessage): RetryFallbackCause {
	return { trigger: message.errorFromAgentLoop ? "agent-loop" : "request-error", reason: message.errorMessage };
}

/** The reason `retry_fallback_applied` shows for a cause. */
export function describeFallbackCause(cause: RetryFallbackCause): string | undefined {
	switch (cause.trigger) {
		case "request-error":
			return t("retryFallback.request", { reason: cause.reason ?? t("retryFallback.noProviderDetail") });
		case "agent-loop":
			return t("retryFallback.stopped", { reason: cause.reason ?? t("retryFallback.noLoopDetail") });
		default:
			return cause.reason;
	}
}

/**
 * The warning shown for `retry_fallback_applied`, by the host terminal and by collab guests: the switch, then its
 * reason as a sanitized, bounded preview.
 */
export function describeFallbackApplied(event: { from: string; to: string; reason?: string }): string {
	const reason = event.reason
		? `\n${previewLine(sanitizeText(event.reason), TRUNCATE_LENGTHS.LINE * PREVIEW_LIMITS.COLLAPSED_LINES)}`
		: "";
	return t("retryFallback.applied", { from: event.from, to: event.to, reason });
}

/** Earliest future reset (epoch ms) any account in `health` reports, or `undefined` when none does. */
export function earliestUsageReset(health: ModelUsageHealth, now: number): number | undefined {
	let earliest: number | undefined;
	for (const account of health.accounts) {
		const reset = account.resetsAt;
		if (
			reset !== undefined &&
			Number.isFinite(reset) &&
			reset > now &&
			(earliest === undefined || reset < earliest)
		) {
			earliest = reset;
		}
	}
	return earliest;
}

/** What the current model stands in for, as status surfaces show it: "Standing in for … while …". */
export function describePreferredModel(preferred: PreferredModel, now: number): string {
	const { selector } = preferred;
	if (!preferred.returns) return t("retryFallback.manual", { selector });
	const reset =
		preferred.resetsAt !== undefined && preferred.resetsAt > now
			? t("retryFallback.reset", { duration: formatDuration(preferred.resetsAt - now) })
			: "";
	return t("retryFallback.auto", { selector, reset });
}

/**
 * Describe the health snapshot that actually caused a preflight switch. `returns` says the
 * session goes back to the source model once its usage reads healthy again.
 */
export function describeUsageFallback(
	health: ModelUsageHealth,
	reservePercent: number,
	returns = false,
	localized = false,
): string {
	const text = localized ? t : original;
	const condition =
		health.state === "reserve"
			? text("retryFallback.reserve", { percent: reservePercent })
			: text(health.accounts.length === 0 ? "retryFallback.ineligible" : "retryFallback.exhausted");
	const now = Date.now();
	const earliestReset = earliestUsageReset(health, now);
	const reset =
		earliestReset !== undefined
			? text("retryFallback.earliest", { duration: formatDuration(earliestReset - now) })
			: "";
	const back = returns ? text("retryFallback.return") : "";
	return text("retryFallback.preflight", { condition, reset, back });
}
