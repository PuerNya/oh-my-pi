import { statsText } from "../i18n";
import { GitBranch } from "lucide-react";
import { getRequestDetails } from "../api";
import {
	formatAiCredits,
	formatCost,
	formatDurationMs,
	formatFolder,
	formatInteger,
	formatMessageCost,
	formatRelativeTime,
	formatTimestamp,
	formatTokensPerSecond,
} from "../data/formatters";
import { useQuery } from "../data/query";
import { buildHash, parseHash } from "../data/useHashRoute";
import { type RequestStatus, requestStatus } from "../data/view-models";
import type { RequestDetails } from "../types";
import { Badge, type Tone } from "./Badge";
import { Drawer, KeyValues } from "./Drawer";
import { JsonBlock } from "./JsonBlock";
import { ErrorState, Skeleton } from "./States";
import "./request-drawer.css";

/** Label and tone for each request outcome; shared by the request tables. */
export const REQUEST_STATUS: Record<RequestStatus, { label: string; tone: Tone }> = {
	ok: { label: statsText("stats.Overview.OK"), tone: "ok" },
	aborted: { label: statsText("stats.RequestDrawer.Aborted"), tone: "warn" },
	failed: { label: statsText("stats.Overview.Failed"), tone: "bad" },
};

export interface RequestDrawerProps {
	id: number | null;
	onClose: () => void;
}

/** Full detail sheet for one model request: timing, tokens, cost, ids, error, and the raw session entry. */
export function RequestDrawer({ id, onClose }: RequestDrawerProps) {
	const query = useQuery(["request", id], ({ signal }) => getRequestDetails(id ?? 0, signal), {
		enabled: id !== null,
	});
	// Never show the previous request's payload under a new id.
	const details = query.stale ? null : query.data;
	const status = details ? REQUEST_STATUS[requestStatus(details)] : null;

	return (
		<Drawer
			open={id !== null}
			onClose={onClose}
			width={620}
			title={details ? <span className="mono">{details.model}</span> : statsText("stats.RequestDrawer.Request")}
			subtitle={
				details ? (
					<>
						{details.provider} ·{" "}
						<span title={formatTimestamp(details.timestamp)}>{formatRelativeTime(details.timestamp)}</span>
					</>
				) : id !== null ? (
					<span className="mono">#{id}</span>
				) : undefined
			}
			actions={
				details && status ? (
					<div className="row" style={{ gap: 6 }}>
						<a
							className="btn"
							data-size="sm"
							data-variant="ghost"
							href={buildHash({
								...parseHash(window.location.hash),
								section: "traces",
								session: details.sessionFile,
							})}
							onClick={onClose}
							title={statsText("stats.RequestDrawer.OpenThisRequestSSessionInThe")}
						>
							<GitBranch size={13} /> {statsText("stats.RequestDrawer.Trace")}
						</a>
						<Badge tone={status.tone}>{status.label}</Badge>
					</div>
				) : undefined
			}
		>
			{details ? (
				<RequestDetailsBody details={details} aborted={requestStatus(details) === "aborted"} />
			) : query.error ? (
				<ErrorState error={query.error} onRetry={query.refetch} />
			) : (
				<div className="stack" style={{ gap: 12 }}>
					<Skeleton height={56} />
					<Skeleton height={120} />
					<Skeleton height={120} />
					<Skeleton height={220} />
				</div>
			)}
		</Drawer>
	);
}

function RequestDetailsBody({ details, aborted }: { details: RequestDetails; aborted: boolean }) {
	const { usage } = details;
	const throughput =
		details.duration !== null && details.duration > 0 && usage.output > 0
			? (usage.output * 1000) / details.duration
			: null;
	// The stats row as ingested, without the session payload shown separately below.
	const { messages, output, ...row } = details;

	return (
		<>
			{details.errorMessage && (
				<section className="request-drawer-error" data-tone={aborted ? "warn" : "bad"} role="note">
					<div className="request-drawer-error-label">
						{aborted ? statsText("stats.RequestDrawer.Aborted") : statsText("stats.Errors.Error")}
					</div>
					<pre className="request-drawer-error-text">{details.errorMessage}</pre>
				</section>
			)}

			<section>
				<div className="section-label">{statsText("stats.RequestDrawer.Timing")}</div>
				<KeyValues
					items={[
						{ key: "at", label: statsText("stats.Traces.Started"), value: formatTimestamp(details.timestamp) },
						{
							key: "duration",
							label: statsText("stats.Overview.Duration"),
							value: formatDurationMs(details.duration),
						},
						{
							key: "ttft",
							label: statsText("stats.Requests.TimeToFirstToken"),
							value: formatDurationMs(details.ttft),
						},
						{
							key: "tps",
							label: statsText("stats.RequestDrawer.OutputTokensS"),
							value: formatTokensPerSecond(throughput),
						},
					]}
				/>
			</section>

			<section>
				<div className="section-label">{statsText("stats.Errors.Tokens")}</div>
				<KeyValues
					items={[
						{ key: "input", label: statsText("stats.Models.UncachedInput"), value: formatInteger(usage.input) },
						{
							key: "cacheRead",
							label: statsText("stats.Costs.CacheRead"),
							value: formatInteger(usage.cacheRead),
						},
						{
							key: "cacheWrite",
							label: statsText("stats.Costs.CacheWrite"),
							value: formatInteger(usage.cacheWrite),
						},
						{ key: "output", label: statsText("stats.Costs.Output"), value: formatInteger(usage.output) },
						{ key: "total", label: statsText("stats.Chart.Total"), value: formatInteger(usage.totalTokens) },
						{
							key: "premium",
							label: statsText("stats.Models.PremiumRequests"),
							value: formatInteger(Math.round((usage.premiumRequests ?? 0) * 100) / 100),
						},
						{ key: "aiu", label: statsText("stats.Models.AICredits"), value: formatAiCredits(usage.aiu?.nano) },
					]}
				/>
			</section>

			<section>
				<div className="section-label">{statsText("stats.Models.APIEquivalentCost")}</div>
				<KeyValues
					items={[
						{ key: "total", label: statsText("stats.Chart.Total"), value: formatMessageCost(details, 4) },
						{ key: "input", label: statsText("stats.Costs.Input"), value: formatCost(usage.cost.input, 4) },
						{
							key: "cacheRead",
							label: statsText("stats.Costs.CacheRead"),
							value: formatCost(usage.cost.cacheRead, 4),
						},
						{
							key: "cacheWrite",
							label: statsText("stats.Costs.CacheWrite"),
							value: formatCost(usage.cost.cacheWrite, 4),
						},
						{ key: "output", label: statsText("stats.Costs.Output"), value: formatCost(usage.cost.output, 4) },
					]}
				/>
			</section>

			<section>
				<div className="section-label">{statsText("stats.RequestDrawer.Identity")}</div>
				<KeyValues
					items={[
						{ key: "id", label: statsText("stats.RequestDrawer.RequestId"), value: details.id ?? "–" },
						{ key: "entry", label: statsText("stats.RequestDrawer.EntryId"), value: details.entryId },
						{ key: "stop", label: statsText("stats.SpanDrawer.StopReason"), value: details.stopReason },
						{ key: "api", label: "API", value: details.api },
						{
							key: "project",
							label: statsText("stats.Errors.Project"),
							value: <span title={details.folder}>{formatFolder(details.folder)}</span>,
						},
					]}
				/>
				<div className="request-drawer-file">
					<span className="kv-key">{statsText("stats.RequestDrawer.SessionFile")}</span>
					<span className="kv-value">{details.sessionFile}</span>
				</div>
			</section>

			{output != null && <JsonBlock data={output} title={statsText("stats.RequestDrawer.OutputMessage")} />}
			<JsonBlock data={messages} title={statsText("stats.RequestDrawer.SessionEntry")} initialCollapsed />
			<JsonBlock data={row} title={statsText("stats.RequestDrawer.StatsRow")} initialCollapsed />
		</>
	);
}
