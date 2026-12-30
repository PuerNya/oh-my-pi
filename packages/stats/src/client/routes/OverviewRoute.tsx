import { statsText } from "../i18n";
import { ArrowRight } from "lucide-react";
import { useMemo, useState } from "react";
import { getOverviewStats, getRecentRequests } from "../api";
import { Legend, ShareBar, TimeChart } from "../charts";
import { OTHER_COLOR } from "../data/colors";
import {
	formatAiCredits,
	formatCompact,
	formatDurationMs,
	formatErrorRate,
	formatEstimatedCost,
	formatInteger,
	formatMessageCost,
	formatPercent,
	formatRelativeTime,
	formatTokensPerSecond,
} from "../data/formatters";
import { useQuery } from "../data/query";
import { bucketAxis, rangeMeta } from "../data/range";
import { densify } from "../data/series";
import {
	buildDecisionModelShare,
	buildUsageTokenShare,
	sumConversationTokens,
	type TokenShareSegment,
	type TokenShareView,
} from "../data/view-models";
import type { AgentType, MessageStats, TimeRange } from "../types";
import {
	Badge,
	Card,
	ChartSkeleton,
	Dot,
	LabelCell,
	PageHeader,
	QueryView,
	Segmented,
	Stat,
	StatGrid,
	Table,
	TableSkeleton,
} from "../ui";

export interface OverviewRouteProps {
	active: boolean;
	range: TimeRange;
	onRequestClick: (id: number) => void;
}

type ActivityMetric = "requests" | "tokens" | "cost";

const ACTIVITY_OPTIONS = [
	{ value: "requests" as const, label: statsText("stats.nav.Requests") },
	{ value: "tokens" as const, label: statsText("stats.Errors.Tokens") },
	{ value: "cost" as const, label: statsText("stats.Models.Cost") },
];

const AGENT_LABEL: Record<AgentType, string> = {
	main: statsText("stats.Overview.MainAgent"),
	subagent: statsText("stats.Overview.Subagents"),
	advisor: statsText("stats.Overview.Advisor"),
};
const AGENT_COLOR: Record<AgentType, string> = {
	main: "var(--chart-primary)",
	subagent: "var(--chart-secondary)",
	advisor: "#9d7bff",
};

const TOKEN_MIX = [
	{ key: "input", label: statsText("stats.Models.UncachedInput"), color: "#5b8cff" },
	{ key: "cacheRead", label: statsText("stats.Costs.CacheRead"), color: "var(--chart-primary)" },
	{ key: "cacheWrite", label: statsText("stats.Costs.CacheWrite"), color: "#f5b54a" },
	{ key: "output", label: statsText("stats.Costs.Output"), color: "var(--chart-secondary)" },
] as const;

export function OverviewRoute({ active, range, onRequestClick }: OverviewRouteProps) {
	const overview = useQuery(["overview", range], ({ signal }) => getOverviewStats(range, signal), { enabled: active });
	const recent = useQuery(["recent-requests"], ({ signal }) => getRecentRequests(12, signal), { enabled: active });
	const [metric, setMetric] = useState<ActivityMetric>("requests");
	const meta = rangeMeta(range);

	const series = useMemo(() => {
		const points = overview.data?.timeSeries ?? [];
		const buckets = bucketAxis(
			range,
			points.map(p => p.timestamp),
		);
		return {
			buckets,
			requests: densify(points, buckets, p => p.requests - p.errors),
			errors: densify(points, buckets, p => p.errors),
			tokens: densify(points, buckets, p => p.tokens),
			cost: densify(points, buckets, p => p.cost),
			all: densify(points, buckets, p => p.requests),
		};
	}, [overview.data, range]);

	const attribution = useMemo(() => {
		const data = overview.data;
		if (!data) return null;
		return {
			usage: buildUsageTokenShare(data.byAgentType, data.bySideChannel),
			decisions: buildDecisionModelShare(data.bySideChannel),
		};
	}, [overview.data]);

	const chartSeries =
		metric === "requests"
			? [
					{
						key: "ok",
						label: statsText("stats.Overview.Succeeded"),
						color: "var(--chart-primary)",
						values: series.requests,
					},
					{ key: "err", label: statsText("stats.Overview.Failed"), color: "var(--bad)", values: series.errors },
				]
			: metric === "tokens"
				? [
						{
							key: "tokens",
							label: statsText("stats.Errors.Tokens"),
							color: "var(--chart-primary)",
							values: series.tokens,
						},
					]
				: [
						{
							key: "cost",
							label: statsText("stats.Overview.APIEquivalent"),
							color: "var(--chart-secondary)",
							values: series.cost,
						},
					];

	return (
		<div className="page">
			<PageHeader
				title={statsText("stats.nav.Overview")}
				description={statsText("stats.Overview.EverythingOmpDidAcrossYourSessionsIn", { v0: meta.windowLabel })}
			/>

			<QueryView query={overview} skeleton={<ChartSkeleton height={112} />}>
				{({ overall }) => (
					<div data-stale={overview.stale} className="stack" style={{ gap: 16 }}>
						<StatGrid min={190}>
							<Stat
								label={statsText("stats.Models.APIEquivalentCost")}
								title={statsText("stats.Costs.WhatThisUsageWouldCostAtPublic")}
								value={formatEstimatedCost(overall.totalCost, overall.unpricedRequests)}
								hint={
									overall.unpricedRequests > 0
										? statsText("stats.Models.Unpriced", { v0: formatInteger(overall.unpricedRequests) })
										: undefined
								}
								spark={series.cost}
								sparkColor="var(--chart-secondary)"
							/>
							<Stat
								label={statsText("stats.nav.Requests")}
								value={formatInteger(overall.totalRequests)}
								hint={statsText("stats.Models.Failed", { v0: formatInteger(overall.failedRequests) })}
								spark={series.all}
							/>
							<Stat
								label={statsText("stats.Overview.ConversationTokens")}
								title={statsText("stats.Models.UncachedInputCacheReadsCacheWritesOutput")}
								value={formatCompact(sumConversationTokens(overall))}
								hint={statsText("stats.Overview.Output", { v0: formatCompact(overall.totalOutputTokens) })}
								spark={series.tokens}
							/>
							<Stat
								label={statsText("stats.Models.CacheRate")}
								title={statsText("stats.Models.CacheReadsUncachedInputCacheReads")}
								value={formatPercent(overall.cacheRate)}
								hint={statsText("stats.Overview.Saved", { v0: formatPercent(overall.cacheSavings) })}
							/>
							<Stat
								label={statsText("stats.Models.ErrorRate")}
								value={formatErrorRate(overall.errorRate)}
								hint={statsText("stats.Overview.SucceededLabel", {
									v0: formatInteger(overall.successfulRequests),
								})}
								spark={series.errors}
								sparkColor="var(--bad)"
							/>
						</StatGrid>
						<StatGrid min={140}>
							<Stat
								size="sm"
								label={statsText("stats.Models.UncachedInput")}
								value={formatCompact(overall.totalInputTokens)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Costs.CacheRead")}
								value={formatCompact(overall.totalCacheReadTokens)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Costs.CacheWrite")}
								value={formatCompact(overall.totalCacheWriteTokens)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Costs.Output")}
								value={formatCompact(overall.totalOutputTokens)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Models.PremiumRequests")}
								value={formatInteger(Math.round(overall.totalPremiumRequests * 100) / 100)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Models.AICredits")}
								value={formatAiCredits(overall.totalAiuNano)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Models.TokensS")}
								value={formatTokensPerSecond(overall.avgTokensPerSecond)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Overview.AvgLatency")}
								value={formatDurationMs(overall.avgDuration)}
							/>
							<Stat
								size="sm"
								label={statsText("stats.Models.AvgTTFT")}
								value={formatDurationMs(overall.avgTtft)}
							/>
						</StatGrid>
					</div>
				)}
			</QueryView>

			<div className="grid grid-main-side">
				<Card
					index={1}
					title={statsText("stats.nav.Activity")}
					description={statsText("stats.Overview.Per", {
						v0:
							meta.bucketMs < 3_600_000
								? statsText("stats.Models.5Minutes")
								: meta.bucketMs < 86_400_000
									? statsText("stats.Models.Hour")
									: statsText("stats.Models.Day"),
					})}
					actions={<Segmented size="sm" options={ACTIVITY_OPTIONS} value={metric} onChange={setMetric} />}
					stale={overview.stale}
				>
					<QueryView query={overview} skeleton={<ChartSkeleton height={260} />}>
						{() => (
							<TimeChart
								buckets={series.buckets}
								bucketMs={meta.bucketMs}
								series={chartSeries}
								height={260}
								format={metric === "cost" ? v => formatEstimatedCost(v, 0) : formatCompact}
							/>
						)}
					</QueryView>
				</Card>

				<Card
					index={2}
					title={statsText("stats.Overview.TokenMix")}
					description={statsText("stats.Overview.WhereConversationTokensWent")}
					stale={overview.stale}
				>
					<QueryView query={overview} skeleton={<ChartSkeleton height={260} />}>
						{({ overall }) => {
							const mix = {
								input: overall.totalInputTokens,
								cacheRead: overall.totalCacheReadTokens,
								cacheWrite: overall.totalCacheWriteTokens,
								output: overall.totalOutputTokens,
							};
							const total = sumConversationTokens(overall);
							return (
								<div className="stack" style={{ gap: 18 }}>
									<div className="stack" style={{ gap: 10 }}>
										<ShareBar
											segments={TOKEN_MIX.map(t => ({
												key: t.key,
												label: t.label,
												value: mix[t.key],
												color: t.color,
											}))}
										/>
										<Legend
											items={TOKEN_MIX.map(t => ({
												key: t.key,
												label: t.label,
												color: t.color,
												value: total > 0 ? formatPercent(mix[t.key] / total, 0) : "–",
											}))}
										/>
									</div>
									{attribution && (
										<div className="stack" style={{ gap: 10 }}>
											<div className="section-label" style={{ marginBottom: 0 }}>
												{statsText("stats.Gain.BySource")}
											</div>
											<ShareBreakdown view={attribution.usage} />
										</div>
									)}
								</div>
							);
						}}
					</QueryView>
				</Card>
			</div>

			{attribution && attribution.decisions.segments.length > 0 && (
				<Card
					index={3}
					title={statsText("stats.Overview.DecisionModels")}
					description={statsText("stats.Overview.WhereDecisionModelTokensWentByUse")}
					stale={overview.stale}
				>
					<ShareBreakdown view={attribution.decisions} wide />
				</Card>
			)}

			<Card
				index={4}
				title={
					<>
						<Dot tone="live" pulse /> {statsText("stats.Overview.LatestRequests")}
					</>
				}
				description={statsText("stats.Overview.MostRecentModelCallsAcrossEverySession")}
				actions={
					<a className="btn" data-size="sm" data-variant="ghost" href={`#/requests?range=${range}`}>
						{statsText("stats.Overview.AllRequests")} <ArrowRight size={13} />
					</a>
				}
				flush
			>
				<QueryView query={recent} skeleton={<TableSkeleton rows={8} />}>
					{rows => (
						<Table
							rows={rows}
							rowKey={row => row.id ?? `${row.sessionFile}:${row.entryId}`}
							onRowClick={row => row.id !== undefined && onRequestClick(row.id)}
							columns={REQUEST_COLUMNS}
							dense
						/>
					)}
				</QueryView>
			</Card>
		</div>
	);
}

function segmentLabel(segment: TokenShareSegment): string {
	if (segment.kind === "agent") return AGENT_LABEL[segment.agentType];
	return segment.category.charAt(0).toUpperCase() + segment.category.slice(1);
}

function segmentColor(segment: TokenShareSegment, colors: ReadonlyMap<string, string>): string {
	if (segment.kind === "agent") return AGENT_COLOR[segment.agentType];
	return colors.get(segment.category) ?? OTHER_COLOR;
}

/**
 * A share bar over one row per segment: swatch, label, requests, tokens, percent of the bar.
 * `wide` lays the rows out in columns, for a card that spans the page.
 */
function ShareBreakdown({ view, wide = false }: { view: TokenShareView; wide?: boolean }) {
	const { segments, categoryColors } = view;
	return (
		<div className="stack" style={{ gap: 10 }}>
			<ShareBar
				segments={segments.map(s => ({
					key: s.key,
					label: segmentLabel(s),
					value: s.tokens,
					color: segmentColor(s, categoryColors),
				}))}
			/>
			<div className={wide ? "grid grid-3" : "stack"} style={{ gap: wide ? "10px 28px" : 10 }}>
				{segments.map(s => (
					<div key={s.key} className="row" style={{ justifyContent: "space-between" }}>
						<span className="row" style={{ minWidth: 0 }}>
							<span className="swatch" style={{ background: segmentColor(s, categoryColors) }} />
							<span className="truncate">{segmentLabel(s)}</span>
							<span className="dim num" style={{ flexShrink: 0 }}>
								{formatInteger(s.requests)} {statsText("stats.Overview.Req")}
							</span>
						</span>
						<span className="row" style={{ flexShrink: 0 }}>
							<span className="dim num">{formatCompact(s.tokens)}</span>
							<span className="num" style={{ minWidth: 48, textAlign: "right" }}>
								{formatPercent(s.share)}
							</span>
						</span>
					</div>
				))}
			</div>
		</div>
	);
}

const REQUEST_COLUMNS = [
	{
		key: "model",
		header: statsText("stats.Costs.Model"),
		render: (row: MessageStats) => <LabelCell primary={row.model} secondary={row.provider} />,
	},
	{
		key: "time",
		header: statsText("stats.Errors.When"),
		render: (row: MessageStats) => <span className="muted">{formatRelativeTime(row.timestamp)}</span>,
	},
	{
		key: "tokens",
		header: statsText("stats.Errors.Tokens"),
		align: "right" as const,
		render: (row: MessageStats) => <span className="num">{formatInteger(row.usage.totalTokens)}</span>,
	},
	{
		key: "cost",
		header: statsText("stats.Models.Cost"),
		align: "right" as const,
		render: (row: MessageStats) => <span className="num">{formatMessageCost(row, 4)}</span>,
	},
	{
		key: "duration",
		header: statsText("stats.Overview.Duration"),
		align: "right" as const,
		render: (row: MessageStats) => <span className="num">{formatDurationMs(row.duration)}</span>,
	},
	{
		key: "status",
		header: statsText("stats.Overview.Status"),
		align: "right" as const,
		render: (row: MessageStats) =>
			row.errorMessage ? (
				<Badge tone="bad">{statsText("stats.Overview.Failed")}</Badge>
			) : (
				<Badge tone="ok">{statsText("stats.Overview.OK")}</Badge>
			),
	},
];
