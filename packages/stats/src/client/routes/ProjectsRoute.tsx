import { statsText } from "../i18n";
import { useDeferredValue, useMemo, useState } from "react";
import { getFolderStats } from "../api";
import { BarList } from "../charts";
import {
	formatCompact,
	formatDurationMs,
	formatErrorRate,
	formatEstimatedCost,
	formatFolder,
	formatInteger,
	formatPercent,
	formatRelativeTime,
} from "../data/formatters";
import { useQuery } from "../data/query";
import { rangeMeta } from "../data/range";
import { buildFolderRows, type FolderRowView } from "../data/view-models";
import type { TimeRange } from "../types";
import {
	Badge,
	Card,
	ChartSkeleton,
	type Column,
	EmptyState,
	errorRateTone,
	MeterCell,
	PageHeader,
	QueryView,
	SearchInput,
	Stat,
	StatGrid,
	Table,
	TableSkeleton,
} from "../ui";
import "./projects.css";

export interface ProjectsRouteProps {
	active: boolean;
	range: TimeRange;
}

/** Rows rendered before "Show all": keeps the first paint cheap with tens of thousands of folders. */
const TABLE_LIMIT = 100;
const TOP_LIMIT = 8;

export function ProjectsRoute({ active, range }: ProjectsRouteProps) {
	const folders = useQuery(["projects", range], ({ signal }) => getFolderStats(range, signal), { enabled: active });
	const [search, setSearch] = useState("");
	// Benchmarks and scratch sessions can leave tens of thousands of one-off temp folders; hide them by default.
	const [hideTemporary, setHideTemporary] = useState(true);
	const query = useDeferredValue(search.trim().toLowerCase());
	const meta = rangeMeta(range);

	const view = useMemo(() => buildFolderRows(folders.data ?? []), [folders.data]);
	const scoped = useMemo(
		() => (hideTemporary ? view.rows.filter(row => !row.temporary) : view.rows),
		[view, hideTemporary],
	);
	const matching = useMemo(
		() => (query ? scoped.filter(row => row.folder.toLowerCase().includes(query)) : scoped),
		[scoped, query],
	);
	const top = useMemo(
		() => ({
			cost: [...scoped].sort((a, b) => b.totalCost - a.totalCost).slice(0, TOP_LIMIT),
			requests: [...scoped].sort((a, b) => b.totalRequests - a.totalRequests).slice(0, TOP_LIMIT),
		}),
		[scoped],
	);
	const topEmpty = (
		<EmptyState
			title={
				view.rows.length === 0
					? statsText("stats.Projects.NoProjectFoldersInThisRange")
					: statsText("stats.Projects.OnlyTemporaryFoldersInThisRange")
			}
		/>
	);
	// Meter scales follow the whole range so a bar's length does not change while filtering.
	const columns = useMemo(() => folderColumns(view.maxRequests, view.maxCost), [view]);

	return (
		<div className="page">
			<PageHeader
				title={statsText("stats.nav.Projects")}
				description={statsText("stats.Projects.UsageBySessionFolderIn", { v0: meta.windowLabel })}
			/>

			<QueryView query={folders} skeleton={<ChartSkeleton height={96} />}>
				{() => (
					<div data-stale={folders.stale}>
						<StatGrid min={180}>
							<Stat
								label={statsText("stats.Projects.Folders")}
								value={formatInteger(view.rows.length)}
								hint={
									view.temporaryCount > 0
										? statsText("stats.Projects.Temporary", { v0: formatInteger(view.temporaryCount) })
										: undefined
								}
							/>
							<Stat
								label={statsText("stats.nav.Requests")}
								value={formatInteger(view.totalRequests)}
								hint={statsText("stats.Models.Failed", { v0: formatInteger(view.failedRequests) })}
							/>
							<Stat
								label={statsText("stats.Models.APIEquivalentCost")}
								title={statsText("stats.Costs.WhatThisUsageWouldCostAtPublic")}
								value={formatEstimatedCost(view.totalCost, view.unpricedRequests)}
								hint={
									view.unpricedRequests > 0
										? statsText("stats.Models.Unpriced", { v0: formatInteger(view.unpricedRequests) })
										: undefined
								}
							/>
							<Stat
								label={statsText("stats.Overview.ConversationTokens")}
								title={statsText("stats.Models.UncachedInputCacheReadsCacheWritesOutput")}
								value={formatCompact(view.conversationTokens)}
							/>
							<Stat
								label={statsText("stats.Models.CacheRate")}
								title={statsText("stats.Projects.CacheReadsUncachedInputCacheReadsAcross")}
								value={formatPercent(view.cacheRate)}
							/>
						</StatGrid>
					</div>
				)}
			</QueryView>

			<div className="grid grid-2">
				<Card
					index={1}
					title={statsText("stats.Projects.TopByCost")}
					description={statsText("stats.Projects.ShareOfAPIEquivalentCost")}
					stale={folders.stale}
				>
					<QueryView
						query={folders}
						skeleton={<ChartSkeleton height={236} />}
						isEmpty={() => top.cost.length === 0}
						empty={topEmpty}
					>
						{() => (
							<BarList
								items={top.cost.map(row => ({
									key: row.folder,
									label: <span className="mono">{formatFolder(row.folder)}</span>,
									value: row.totalCost,
									display: `${formatEstimatedCost(row.totalCost, row.unpricedRequests)} · ${formatPercent(row.costShare)}`,
									color: "var(--chart-secondary)",
								}))}
								onSelect={setSearch}
							/>
						)}
					</QueryView>
				</Card>
				<Card
					index={2}
					title={statsText("stats.Projects.TopByRequests")}
					description={statsText("stats.Projects.ShareOfAllRequests")}
					stale={folders.stale}
				>
					<QueryView
						query={folders}
						skeleton={<ChartSkeleton height={236} />}
						isEmpty={() => top.requests.length === 0}
						empty={topEmpty}
					>
						{() => (
							<BarList
								items={top.requests.map(row => ({
									key: row.folder,
									label: <span className="mono">{formatFolder(row.folder)}</span>,
									value: row.totalRequests,
									display: `${formatInteger(row.totalRequests)} · ${formatPercent(row.requestShare)}`,
								}))}
								onSelect={setSearch}
							/>
						)}
					</QueryView>
				</Card>
			</div>

			<Card
				index={3}
				title={statsText("stats.Projects.Folders")}
				description={
					folders.data
						? matching.length === view.rows.length
							? statsText("stats.Projects.FoldersLabel", { v0: formatInteger(view.rows.length) })
							: statsText("stats.Projects.OfFolders", {
									v0: formatInteger(matching.length),
									v1: formatInteger(view.rows.length),
								})
						: undefined
				}
				actions={
					<>
						{view.temporaryCount > 0 && (
							<label className="check" title={statsText("stats.Projects.SessionFoldersUnderTmpOrVarFolders")}>
								<input
									type="checkbox"
									checked={hideTemporary}
									onChange={e => setHideTemporary(e.target.checked)}
								/>
								{statsText("stats.Projects.HideTemporary")}
								{formatInteger(view.temporaryCount)})
							</label>
						)}
						<SearchInput
							value={search}
							onChange={setSearch}
							placeholder={statsText("stats.Projects.FilterFolders")}
							width={240}
						/>
					</>
				}
				flush
				stale={folders.stale}
			>
				<QueryView query={folders} skeleton={<TableSkeleton rows={10} />}>
					{() => (
						<Table
							rows={matching}
							rowKey={row => row.folder}
							columns={columns}
							initialSort={{ key: "cost", dir: "desc" }}
							limit={TABLE_LIMIT}
							dense
							empty={
								<EmptyState
									title={
										view.rows.length === 0
											? statsText("stats.Projects.NoProjectFoldersInThisRange")
											: statsText("stats.Projects.NoFoldersMatch")
									}
									hint={
										view.rows.length === 0
											? statsText("stats.Frustration.TryALongerRange")
											: hideTemporary && view.temporaryCount > 0
												? statsText("stats.Projects.TemporaryFoldersAreHidden")
												: undefined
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

function folderColumns(maxRequests: number, maxCost: number): Column<FolderRowView>[] {
	return [
		{
			key: "folder",
			header: statsText("stats.Projects.Folder"),
			sort: row => row.folder,
			render: row => (
				<span className="row projects-folder" title={row.folder || statsText("stats.formatters.Root")}>
					<span className="mono truncate">{formatFolder(row.folder)}</span>
					{row.temporary && <Badge>{statsText("stats.Projects.Temp")}</Badge>}
				</span>
			),
		},
		{
			key: "requests",
			header: statsText("stats.nav.Requests"),
			align: "right",
			sort: row => row.totalRequests,
			render: row => (
				<span title={statsText("stats.Projects.OfAllRequests", { v0: formatPercent(row.requestShare) })}>
					<MeterCell value={row.totalRequests} max={maxRequests} display={formatInteger(row.totalRequests)} />
				</span>
			),
		},
		{
			key: "cost",
			header: statsText("stats.Models.Cost"),
			title: statsText("stats.Projects.APIEquivalentCostAtPublicAPIRates"),
			align: "right",
			sort: row => row.totalCost,
			render: row => (
				<span title={statsText("stats.Projects.OfAllCost", { v0: formatPercent(row.costShare) })}>
					<MeterCell
						value={row.totalCost}
						max={maxCost}
						display={formatEstimatedCost(row.totalCost, row.unpricedRequests)}
						color="var(--chart-secondary)"
					/>
				</span>
			),
		},
		{
			key: "tokens",
			header: statsText("stats.Errors.Tokens"),
			title: statsText("stats.Models.UncachedInputCacheReadsCacheWritesOutput"),
			align: "right",
			sort: row => row.conversationTokens,
			render: row => (
				<span className="num" title={formatInteger(row.conversationTokens)}>
					{formatCompact(row.conversationTokens)}
				</span>
			),
		},
		{
			key: "cacheRate",
			header: statsText("stats.Models.CacheRate"),
			title: statsText("stats.Models.CacheReadsUncachedInputCacheReads"),
			align: "right",
			sort: row => row.cacheRate,
			render: row => <span className="num">{formatPercent(row.cacheRate)}</span>,
		},
		{
			key: "cacheSavings",
			header: statsText("stats.Models.CacheSavings"),
			title: statsText("stats.Projects.PromptInputCostSavedVersusBillingThe"),
			align: "right",
			sort: row => row.cacheSavings,
			render: row => (
				<span className={`num ${row.cacheSavings < 0 ? "tone-bad" : "muted"}`}>
					{formatPercent(row.cacheSavings)}
				</span>
			),
		},
		{
			key: "errorRate",
			header: statsText("stats.nav.Errors"),
			align: "right",
			sort: row => row.errorRate,
			render: row => (
				<span title={statsText("stats.Models.Failed", { v0: formatInteger(row.failedRequests) })}>
					<Badge tone={row.failedRequests > 0 ? errorRateTone(row.errorRate) : "neutral"} mono>
						{formatErrorRate(row.errorRate)}
					</Badge>
				</span>
			),
		},
		{
			key: "duration",
			header: statsText("stats.Models.AvgDuration"),
			align: "right",
			sort: row => row.avgDuration ?? -1,
			render: row => <span className="num">{formatDurationMs(row.avgDuration)}</span>,
		},
		{
			key: "last",
			header: statsText("stats.Projects.LastActive"),
			align: "right",
			sort: row => row.lastTimestamp,
			render: row => <span className="dim">{formatRelativeTime(row.lastTimestamp)}</span>,
		},
	];
}
