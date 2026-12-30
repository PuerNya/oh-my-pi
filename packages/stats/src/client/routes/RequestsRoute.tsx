import { statsText } from "../i18n";
import { useMemo, useState } from "react";
import { getRecentRequests } from "../api";
import {
	formatCompact,
	formatDurationMs,
	formatErrorRate,
	formatEstimatedCost,
	formatFolder,
	formatInteger,
	formatRelativeTime,
	formatTimestamp,
} from "../data/formatters";
import { useQuery } from "../data/query";
import { rangeMeta } from "../data/range";
import { type RequestStatus, requestStatus, summarizeRequests } from "../data/view-models";
import { REQUEST_STATUS } from "../ui/RequestDrawer";
import { REQUEST_COST_COLUMN, RequestTable } from "../ui/RequestTable";
import type { MessageStats, TimeRange } from "../types";
import {
	Card,
	type Column,
	Dot,
	EmptyState,
	LabelCell,
	PageHeader,
	QueryView,
	SearchInput,
	Segmented,
	Skeleton,
	Stat,
	StatGrid,
	TableSkeleton,
} from "../ui";

export interface RequestsRouteProps {
	active: boolean;
	range: TimeRange;
	onRequestClick: (id: number) => void;
}

/** How many of the newest requests to load; "Load more" steps through these. */
const LOAD_STEPS = [500, 2_000, 10_000] as const;

type StatusFilter = "all" | RequestStatus;

export function RequestsRoute({ active, range, onRequestClick }: RequestsRouteProps) {
	const [step, setStep] = useState(0);
	const limit = LOAD_STEPS[step];
	const log = useQuery(["requests-log", limit], ({ signal }) => getRecentRequests(limit, signal), { enabled: active });
	const [search, setSearch] = useState("");
	const [status, setStatus] = useState<StatusFilter>("all");
	const meta = rangeMeta(range);

	const view = useMemo(() => {
		const rows = log.data ?? [];
		const cutoff = meta.spanMs === null ? null : Date.now() - meta.spanMs;
		const inRange = cutoff === null ? rows : rows.filter(row => row.timestamp >= cutoff);
		// The loaded window covers the whole range when the server ran out of rows
		// or the oldest loaded row is already older than the range start. Stale
		// rows belong to a smaller limit that is being replaced.
		const complete = !log.stale && (rows.length < limit || (cutoff !== null && inRange.length < rows.length));
		const counts: Record<StatusFilter, number> = { all: inRange.length, ok: 0, aborted: 0, failed: 0 };
		for (const row of inRange) counts[requestStatus(row)]++;
		return { loaded: rows.length, inRange, complete, counts, summary: summarizeRequests(inRange) };
	}, [log.data, log.stale, limit, meta.spanMs]);

	const filtered = useMemo(() => {
		const needle = search.trim().toLowerCase();
		return view.inRange.filter(
			row =>
				(status === "all" || requestStatus(row) === status) &&
				(needle === "" ||
					row.model.toLowerCase().includes(needle) ||
					row.provider.toLowerCase().includes(needle) ||
					row.folder.toLowerCase().includes(needle)),
		);
	}, [view.inRange, search, status]);

	const { summary, counts, complete } = view;
	const nextStep = step + 1 < LOAD_STEPS.length ? LOAD_STEPS[step + 1] : null;
	const loadMore =
		nextStep !== null ? (
			<button
				type="button"
				className="btn"
				data-size="sm"
				disabled={log.refreshing}
				onClick={() => setStep(step + 1)}
			>
				{log.refreshing && log.stale
					? statsText("stats.Errors.Loading")
					: statsText("stats.Errors.LoadLatest", { v0: formatInteger(nextStep) })}
			</button>
		) : undefined;

	const statusOptions = (["all", "ok", "aborted", "failed"] as const).map(value => ({
		value,
		label: (
			<>
				{value === "all" ? statsText("stats.range.All") : REQUEST_STATUS[value].label}{" "}
				<span className="dim num">{formatCompact(counts[value])}</span>
			</>
		),
	}));

	return (
		<div className="page">
			<PageHeader
				title={statsText("stats.nav.Requests")}
				description={statsText("stats.Requests.EveryModelCallOmpMadeInNewest", { v0: meta.windowLabel })}
			/>

			<QueryView query={log} skeleton={<Skeleton height={96} style={{ borderRadius: 12 }} />}>
				{() => (
					<div data-stale={log.stale}>
						<StatGrid min={160}>
							<Stat
								label={statsText("stats.nav.Requests")}
								value={formatInteger(summary.requests)}
								hint={
									summary.oldest === null
										? statsText("stats.Errors.NoneIn", { v0: meta.windowLabel })
										: statsText("stats.Requests.Since", { v0: formatRelativeTime(summary.oldest) })
								}
							/>
							<Stat
								label={statsText("stats.Overview.Failed")}
								value={formatInteger(summary.failed)}
								hint={statsText("stats.Requests.Aborted", {
									v0: summary.requests > 0 ? formatErrorRate(summary.failed / summary.requests) : "–",
									v1: formatInteger(summary.aborted),
								})}
							/>
							<Stat
								label={statsText("stats.Errors.Tokens")}
								title={statsText("stats.Requests.TotalTokensAcrossTheseRequests")}
								value={formatCompact(summary.tokens)}
							/>
							<Stat
								label={statsText("stats.Models.APIEquivalentCost")}
								title={statsText("stats.Requests.WhatTheseRequestsWouldCostAtPublic")}
								value={formatEstimatedCost(summary.cost, summary.unpriced)}
								hint={
									summary.unpriced > 0
										? statsText("stats.Models.Unpriced", { v0: formatInteger(summary.unpriced) })
										: undefined
								}
							/>
							<Stat
								label={statsText("stats.Requests.MedianDuration")}
								value={formatDurationMs(summary.medianDuration)}
								hint={`p95 ${formatDurationMs(summary.p95Duration)}`}
							/>
							<Stat
								label={statsText("stats.Requests.MedianTTFT")}
								title={statsText("stats.Requests.TimeToFirstToken")}
								value={formatDurationMs(summary.medianTtft)}
							/>
						</StatGrid>
					</div>
				)}
			</QueryView>

			<Card
				index={1}
				title={statsText("stats.Requests.RequestLog")}
				description={
					log.data === null
						? statsText("stats.Requests.LoadingTheLatestRequests")
						: complete
							? statsText("stats.Requests.OfRequestsIn", {
									v0: formatInteger(filtered.length),
									v1: formatInteger(summary.requests),
									v2: meta.windowLabel,
								})
							: statsText("stats.Requests.OfTheLatestRequests", {
									v0: formatInteger(filtered.length),
									v1: formatInteger(summary.requests),
								})
				}
				actions={
					<>
						<SearchInput
							value={search}
							onChange={setSearch}
							placeholder={statsText("stats.Requests.ModelProviderOrProject")}
						/>
						<Segmented
							size="sm"
							aria-label={statsText("stats.Overview.Status")}
							options={statusOptions}
							value={status}
							onChange={setStatus}
						/>
					</>
				}
				flush
				stale={log.stale}
				footer={
					log.data !== null && !complete ? (
						<>
							<span>
								{statsText("stats.Errors.ShowingTheLatest")} {formatInteger(view.loaded)}{" "}
								{statsText("stats.Requests.RequestsBackTo")}{" "}
								{summary.oldest === null ? "–" : formatTimestamp(summary.oldest)}
								{statsText("stats.Requests.OlderRequestsIn")} {meta.windowLabel}{" "}
								{statsText("stats.Requests.AreNotLoaded")}
							</span>
							{loadMore}
						</>
					) : undefined
				}
			>
				<QueryView query={log} skeleton={<TableSkeleton rows={12} />}>
					{() => (
						<RequestTable
							rows={filtered}
							columns={REQUEST_COLUMNS}
							limit={100}
							onRequestClick={onRequestClick}
							empty={
								<EmptyState
									title={
										summary.requests === 0
											? statsText("stats.Requests.NoRequestsIn", { v0: meta.windowLabel })
											: statsText("stats.Requests.NoRequestsMatch")
									}
									hint={
										summary.requests === 0
											? undefined
											: statsText("stats.Requests.ClearTheSearchOrStatusFilter")
									}
								/>
							}
						/>
					)}
				</QueryView>
			</Card>
		</div>
	);
}

const REQUEST_COLUMNS: readonly Column<MessageStats>[] = [
	{
		key: "model",
		header: statsText("stats.Costs.Model"),
		sort: row => row.model,
		render: row => <LabelCell primary={<span className="mono">{row.model}</span>} secondary={row.provider} />,
	},
	{
		key: "time",
		header: statsText("stats.Errors.When"),
		sort: row => row.timestamp,
		render: row => (
			<span className="muted" title={formatTimestamp(row.timestamp)}>
				{formatRelativeTime(row.timestamp)}
			</span>
		),
	},
	{
		key: "project",
		header: statsText("stats.Errors.Project"),
		sort: row => row.folder,
		render: row => (
			<span className="mono muted truncate" title={row.folder} style={{ display: "block", maxWidth: 180 }}>
				{formatFolder(row.folder)}
			</span>
		),
	},
	{
		key: "input",
		header: statsText("stats.Costs.Input"),
		title: statsText("stats.Requests.UncachedInputTokens"),
		align: "right",
		sort: row => row.usage.input,
		render: row => <span className="num">{formatCompact(row.usage.input)}</span>,
	},
	{
		key: "cache",
		header: statsText("stats.Costs.CacheRead"),
		title: statsText("stats.Requests.CacheReadTokensHoverACellFor"),
		align: "right",
		sort: row => row.usage.cacheRead,
		render: row => (
			<span
				className="num"
				title={statsText("stats.Requests.CacheWrite", { v0: formatInteger(row.usage.cacheWrite) })}
			>
				{formatCompact(row.usage.cacheRead)}
			</span>
		),
	},
	{
		key: "output",
		header: statsText("stats.Costs.Output"),
		align: "right",
		sort: row => row.usage.output,
		render: row => <span className="num">{formatCompact(row.usage.output)}</span>,
	},
	REQUEST_COST_COLUMN,
	{
		key: "duration",
		header: statsText("stats.Overview.Duration"),
		align: "right",
		sort: row => row.duration ?? -1,
		render: row => <span className="num">{formatDurationMs(row.duration)}</span>,
	},
	{
		key: "ttft",
		header: statsText("stats.Models.TTFT"),
		title: statsText("stats.Requests.TimeToFirstToken"),
		align: "right",
		sort: row => row.ttft ?? -1,
		render: row => <span className="num muted">{formatDurationMs(row.ttft)}</span>,
	},
	{
		key: "status",
		header: statsText("stats.Overview.Status"),
		sort: row => requestStatus(row),
		render: row => {
			const status = REQUEST_STATUS[requestStatus(row)];
			return (
				<span title={row.errorMessage ?? undefined}>
					<LabelCell
						lead={<Dot tone={status.tone} />}
						primary={status.label}
						secondary={<span className="mono">{row.stopReason}</span>}
					/>
				</span>
			);
		},
	},
];
