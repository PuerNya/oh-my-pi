import { formatDuration } from "@oh-my-pi/pi-utils";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "./retry-display.messages.json" with { type: "json" };
import type { RetrySummary, RetryProgress } from "./retry-state";

const t = defineMessages(messages);

export function retryStatusText(
	progress: Pick<RetryProgress, "phase" | "completed" | "deadline" | "source"> &
		Partial<Pick<RetryProgress, "groups" | "model">>,
	now = Date.now(),
): string {
	const { completed: n, deadline, source } = progress;
	const phase =
		progress.phase === "waiting"
			? deadline !== undefined && deadline <= now
				? "preparing"
				: "wait"
			: progress.phase;
	if (progress.groups === 0 && progress.model && phase !== "wait")
		return t(phase === "preparing" ? "retry.queued" : "retry.attempt", { model: progress.model });
	const state =
		n === 0
			? t(`retry.${phase}.first`)
			: n === 1
				? t(`retry.${phase}.one`, { next: n + 1 })
				: t(`retry.${phase}.many`, { n, next: n + 1 });
	return phase === "wait" && deadline !== undefined
		? t("retry.wait.time", {
				state,
				time: formatDuration(Math.max(0, deadline - now)),
				reason: t(`retry.wait.${source ?? "backoff"}`),
			})
		: state;
}

export function retrySummaryText({ completed: n, groups, outcome }: RetrySummary): string {
	const result =
		n === 0 && outcome !== "recovered"
			? t(`retry.${outcome}.none`)
			: n === 1
				? t(`retry.${outcome}.one`)
				: t(`retry.${outcome}.many`, { n });
	if (outcome === "recovered") return result;
	return groups === 1 ? t("retry.group.one", { result }) : t("retry.group.many", { result, groups });
}

export function retryHint(progress: RetryProgress, key?: string, cancel?: string): string {
	const now = progress.phase === "waiting";
	const hint =
		progress.phase === "preparing" || !key
			? ""
			: t(
					now
						? progress.source === "quota" || progress.source === "credentials"
							? "retry.recheck"
							: "retry.refresh"
						: "retry.restart",
					{ key },
				);
	return [hint, cancel ? t("retry.cancel", { key: cancel }) : ""].filter(Boolean).join(" · ");
}

export function switchText(from: string, to: string, manual: boolean): string {
	return t(manual ? "retry.manual" : "retry.source", { from, to });
}
