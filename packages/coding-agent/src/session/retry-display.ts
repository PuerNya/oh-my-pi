import { formatDuration } from "@oh-my-pi/pi-utils";
import type { RetrySummary, RetryProgress, RetryWaitSource } from "./retry-state";
const reasons: Record<RetryWaitSource, string> = {
	backoff: "local backoff",
	provider: "provider retry delay",
	concurrency: "concurrency limit",
	capacity: "model capacity",
	quota: "quota reset",
	credentials: "credential availability",
	round: "next round",
};
export function retryStatusText(
	progress: Pick<RetryProgress, "phase" | "completed" | "deadline" | "source"> &
		Partial<Pick<RetryProgress, "groups" | "model">>,
	now = Date.now(),
): string {
	const { completed: n, deadline, source } = progress;
	const phase =
		progress.phase === "waiting" && deadline !== undefined && deadline <= now ? "preparing" : progress.phase;
	if (progress.groups === 0 && progress.model && phase !== "waiting")
		return (phase === "preparing" ? "Preparing a request to " : "Sending to ") + progress.model;
	const state =
		phase === "waiting"
			? `waiting for retry ${n + 1}`
			: phase === "preparing"
				? `preparing retry ${n + 1}`
				: `retry ${n + 1} in progress`;
	const prefix =
		n === 0 ? state[0]!.toUpperCase() + state.slice(1) : `${n} ${n === 1 ? "retry" : "retries"} completed, ${state}`;
	return phase === "waiting" && deadline !== undefined
		? `${prefix} · ${formatDuration(Math.max(0, deadline - now))} (${reasons[source ?? "backoff"]})`
		: prefix;
}
export function retrySummaryText({ completed: n, groups, outcome }: RetrySummary): string {
	const verb = {
		recovered: "Recovered",
		failed: "Failed",
		cancelled: "Cancelled",
		fallback: "Fell back",
		switched: "Switched manually",
	}[outcome];
	const result =
		n === 0
			? outcome === "fallback"
				? "Direct fallback"
				: outcome === "cancelled"
					? "Retry cancelled"
					: outcome === "failed"
						? "Request failed"
						: verb
			: `${verb} after ${n} ${n === 1 ? "retry" : "retries"}`;
	return outcome === "recovered" ? result : `${result} · ${groups} error ${groups === 1 ? "type" : "types"}`;
}
export function retryHint(progress: RetryProgress, key?: string, cancel?: string): string {
	const action =
		progress.phase === "running"
			? "Restart request"
			: progress.source === "quota" || progress.source === "credentials"
				? "Check availability"
				: "Retry now";
	return [progress.phase !== "preparing" && key ? key + " " + action : "", cancel ? cancel + " Cancel" : ""]
		.filter(Boolean)
		.join(" · ");
}
export function switchText(from: string, to: string, manual: boolean): string {
	return `${manual ? "Model switch" : "Fallback"}: ${from} -> ${to}`;
}
