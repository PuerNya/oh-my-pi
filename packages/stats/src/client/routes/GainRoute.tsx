import { statsText } from "../i18n";
import { useMemo, useState } from "react";
import { getGainDashboardStats } from "../api";
import { Chart, type ChartSeries, Legend } from "../charts";
import { formatBytes, formatCompact, formatInteger, formatPercent } from "../data/formatters";
import { useQuery } from "../data/query";
import { bucketAxis, rangeMeta } from "../data/range";
import { densify } from "../data/series";
import type { GainSource, GainSourceTotals, TimeRange } from "../types";
import {
	Card,
	ChartSkeleton,
	type Column,
	EmptyState,
	MeterCell,
	PageHeader,
	QueryView,
	Stat,
	StatGrid,
	Table,
} from "../ui";

export interface GainRouteProps {
	active: boolean;
	range: TimeRange;
}

const DAY_MS = 86_400_000;

const SOURCE_LABEL: Record<GainSource, string> = {
	snapcompact: statsText("stats.Gain.SnapcompactImagedToolResults"),
	compaction: statsText("stats.Gain.SnapcompactCompactionContextFreed"),
};

/** The server buckets gain by local calendar day (`YYYY-MM-DD`). */
const DAY_LABEL = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

interface SourceRow extends GainSourceTotals {
	source: GainSource;
	/** Share of all saved tokens (0-1). */
	share: number;
}

export function GainRoute({ active, range }: GainRouteProps) {
	const [project, setProject] = useState<string | null>(null);
	const gain = useQuery(["gain", range, project], ({ signal }) => getGainDashboardStats(range, project, signal), {
		enabled: active,
	});
	const meta = rangeMeta(range);
	const data = gain.data;

	const series = useMemo(() => {
		// A date-time string without an offset parses as local midnight.
		const points = (data?.timeSeries ?? []).map(p => ({ ...p, timestamp: Date.parse(`${p.date}T00:00:00`) }));
		const buckets = bucketAxis(
			range,
			points.map(p => p.timestamp),
			DAY_MS,
		);
		const daily = densify(points, buckets, p => p.total);
		let running = 0;
		const cumulative = daily.map(v => (running += v));
		return { buckets, daily, cumulative };
	}, [data, range]);

	const sourceRows = useMemo((): SourceRow[] => {
		if (!data) return [];
		const total = data.overall.savedTokens;
		return (Object.keys(data.bySource) as GainSource[]).map(source => ({
			...data.bySource[source],
			source,
			share: total > 0 ? data.bySource[source].savedTokens / total : 0,
		}));
	}, [data]);

	const projects = data?.projects ?? [];
	// Keep the chosen project selectable even when the current range never saw it.
	const projectOptions = project !== null && !projects.includes(project) ? [project, ...projects] : projects;
	const scope = project ? statsText("stats.Gain.For", { v0: project }) : "";

	const chartSeries: ChartSeries[] = [
		{ key: "daily", label: statsText("stats.Gain.SavedPerDay"), color: "var(--chart-primary)", values: series.daily },
		{
			key: "cumulative",
			label: statsText("stats.Gain.Cumulative"),
			color: "var(--chart-secondary)",
			values: series.cumulative,
			kind: "line",
			axis: "right",
		},
	];

	return (
		<div className="page">
			<PageHeader
				title={statsText("stats.nav.Gain")}
				description={statsText("stats.Gain.ContextSnapcompactFreedByCompactingAndTokens", {
					v0: scope,
					v1: meta.windowLabel,
				})}
				actions={
					projectOptions.length > 0 && (
						<select
							className="input"
							aria-label={statsText("stats.Errors.Project")}
							value={project ?? ""}
							onChange={e => setProject(e.target.value || null)}
							style={{ maxWidth: 320 }}
						>
							<option value="">{statsText("stats.Gain.AllProjects")}</option>
							{projectOptions.map(p => (
								<option key={p} value={p}>
									{p}
								</option>
							))}
						</select>
					)
				}
			/>

			<QueryView
				query={gain}
				skeleton={<ChartSkeleton height={96} />}
				isEmpty={stats => stats.overall.hits === 0 && stats.timeSeries.length === 0}
				empty={
					<Card>
						<EmptyState
							title={statsText("stats.Gain.NoSavingsRecordedIn", { v0: scope, v1: meta.windowLabel })}
							hint={
								range === "all"
									? statsText("stats.Gain.SavingsAppearHereOnceSnapcompactCompactsThe")
									: statsText("stats.Frustration.TryALongerRange")
							}
						/>
					</Card>
				}
			>
				{({ overall }) => (
					<>
						<div data-stale={gain.stale}>
							<StatGrid min={180}>
								<Stat
									label={statsText("stats.Gain.SavedTokens")}
									value={formatCompact(overall.savedTokens)}
									hint={formatInteger(overall.savedTokens)}
									spark={series.daily}
								/>
								<Stat label={statsText("stats.Gain.SavedBytes")} value={formatBytes(overall.savedBytes)} />
								<Stat
									label={statsText("stats.Gain.Reduction")}
									title={statsText("stats.Gain.SavedBytesOriginalBytesWhenTheOriginal")}
									value={overall.reductionPercent !== null ? formatPercent(overall.reductionPercent) : "–"}
									hint={
										overall.reductionPercent === null
											? statsText("stats.Gain.OriginalSizeNotRecorded")
											: undefined
									}
								/>
								<Stat label={statsText("stats.Gain.Hits")} value={formatInteger(overall.hits)} />
								<Stat
									label={statsText("stats.Gain.SavedPerHit")}
									value={overall.hits > 0 ? formatCompact(overall.savedTokens / overall.hits) : "–"}
									hint="tokens"
								/>
							</StatGrid>
						</div>

						<Card
							index={1}
							title={statsText("stats.Gain.SavingsOverTime")}
							description={statsText("stats.Gain.TokensSavedPerDayWithTheRunning")}
							actions={<Legend items={chartSeries.map(s => ({ key: s.key, label: s.label, color: s.color }))} />}
							stale={gain.stale}
						>
							<Chart
								slots={series.buckets.length}
								tickLabel={i => DAY_LABEL.format(series.buckets[i])}
								series={chartSeries}
								height={260}
								formatTooltip={formatInteger}
								formatRight={formatCompact}
							/>
						</Card>

						<Card
							index={2}
							title={statsText("stats.Gain.BySource")}
							description={statsText("stats.Gain.SavingsPerSubsystem")}
							flush
							stale={gain.stale}
						>
							<Table rows={sourceRows} rowKey={row => row.source} columns={SOURCE_COLUMNS} />
						</Card>
					</>
				)}
			</QueryView>
		</div>
	);
}

const SOURCE_COLUMNS: Column<SourceRow>[] = [
	{
		key: "source",
		header: statsText("stats.Gain.Source"),
		sort: row => row.source,
		render: row => <span className="cell-primary">{SOURCE_LABEL[row.source]}</span>,
	},
	{
		key: "tokens",
		header: statsText("stats.Gain.SavedTokens"),
		align: "right",
		sort: row => row.savedTokens,
		render: row => (
			<span title={formatInteger(row.savedTokens)}>
				<MeterCell value={row.share} max={1} display={formatCompact(row.savedTokens)} />
			</span>
		),
	},
	{
		key: "share",
		header: statsText("stats.Costs.Share"),
		align: "right",
		sort: row => row.share,
		render: row => <span className="num muted">{formatPercent(row.share)}</span>,
	},
	{
		key: "bytes",
		header: statsText("stats.Gain.SavedBytes"),
		align: "right",
		sort: row => row.savedBytes,
		render: row => <span className="num">{formatBytes(row.savedBytes)}</span>,
	},
	{
		key: "hits",
		header: statsText("stats.Gain.Hits"),
		align: "right",
		sort: row => row.hits,
		render: row => <span className="num">{formatInteger(row.hits)}</span>,
	},
	{
		key: "reduction",
		header: statsText("stats.Gain.Reduction"),
		align: "right",
		sort: row => row.reductionPercent ?? -1,
		render: row => (
			<span className="num">{row.reductionPercent !== null ? formatPercent(row.reductionPercent) : "–"}</span>
		),
	},
];
