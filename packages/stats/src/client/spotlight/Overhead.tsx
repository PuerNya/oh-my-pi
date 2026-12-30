import { statsText } from "../i18n";
import { TriangleAlert } from "lucide-react";
import { Fragment } from "react";
import { formatCost, formatDurationMs, formatInteger } from "../data/formatters";
import type { SpotlightDashboardStats, SpotlightFailureCause, SpotlightOverhead } from "../types";
import { Badge, Card, type Column, errorRateTone, Table } from "../ui";
import { formatShare } from "./meta";

/** p50 with p90 beside it, dim. */
function Percentiles({ p50, p90 }: { p50: number | null; p90: number | null }) {
	if (p50 === null) return <span className="dim">–</span>;
	return (
		<span className="num">
			{formatDurationMs(p50)}
			<span className="dim"> / {formatDurationMs(p90)}</span>
		</span>
	);
}

/** Causes whose code words don't read well; the rest show their code with spaces. */
const CAUSE_LABELS: Record<string, string> = {
	no_credential: statsText("stats.Overhead.NotSignedIn"),
	transport: statsText("stats.Overhead.Network"),
};

/** A failure cause as the card names it: `http_502` reads "HTTP 502", any other code its words. */
function causeLabel(cause: string): string {
	const http = /^http_(\d+)$/.exec(cause);
	if (http) return `HTTP ${http[1]}`;
	return CAUSE_LABELS[cause] ?? cause.replaceAll("_", " ");
}

/** Each cause with its share of the results that called Spotlight; its result count on hover. */
function FailureCauses({ causes }: { causes: readonly SpotlightFailureCause[] }) {
	if (causes.length === 0) return <span className="dim">–</span>;
	return (
		<span>
			{causes.map(({ cause, results, share }, i) => (
				<Fragment key={cause}>
					{i > 0 && <span className="dim"> · </span>}
					<span
						className="spot-nowrap"
						title={statsText("stats.Overhead.Results", { v0: formatInteger(results) })}
					>
						{causeLabel(cause)} <span className="num">{formatShare(share)}</span>
					</span>
				</Fragment>
			))}
		</span>
	);
}

const COLUMNS: Column<SpotlightOverhead>[] = [
	{
		key: "failures",
		header: statsText("stats.Overhead.SpotlightFailures"),
		align: "right",
		sort: row => row.failureRate ?? -1,
		title: statsText("stats.Overhead.ResultsWhoseSpotlightCallsFailedOrTimed"),
		render: row =>
			row.failureRate === null ? (
				<span className="dim">–</span>
			) : (
				<Badge tone={errorRateTone(row.failureRate)} mono>
					{formatShare(row.failureRate)}
				</Badge>
			),
	},
	{
		key: "causes",
		header: statsText("stats.Overhead.FailureCauses"),
		align: "right",
		sort: row => row.failureCauses[0]?.share ?? -1,
		wrap: true,
		title: statsText("stats.Overhead.WhyTheCallsFailedAsSharesOf"),
		render: row => <FailureCauses causes={row.failureCauses} />,
	},
	{
		key: "failedWait",
		header: statsText("stats.Overhead.WaitedOnFailures"),
		align: "right",
		sort: row => row.failedWaitMs,
		title: statsText("stats.Overhead.WallTimeToolCallsSpentOnSpotlight"),
		render: row =>
			row.failedWaitMs > 0 ? (
				<span className="num">{formatDurationMs(row.failedWaitMs)}</span>
			) : (
				<span className="dim">–</span>
			),
	},
	{
		key: "results",
		header: statsText("stats.Overhead.ResultsLabel"),
		align: "right",
		sort: row => row.results,
		title: statsText("stats.Overhead.ResultsSpotlightEvaluatedHeldOutOnesIncluded"),
		render: row => <span className="num">{formatInteger(row.results)}</span>,
	},
	{
		key: "shape",
		header: statsText("stats.Overhead.ShapingP50P90"),
		align: "right",
		sort: row => row.shapeMsP50 ?? -1,
		title: statsText("stats.Overhead.WallTimeShapingAddedToATool"),
		render: row => <Percentiles p50={row.shapeMsP50} p90={row.shapeMsP90} />,
	},
	{
		key: "spotlight",
		header: statsText("stats.Overhead.SpotlightP50P90"),
		align: "right",
		sort: row => row.spotlightMsP50 ?? -1,
		title: statsText("stats.Overhead.SpotlightSOwnRequestTimeOverResults"),
		render: row => <Percentiles p50={row.spotlightMsP50} p90={row.spotlightMsP90} />,
	},
	{
		key: "usd",
		header: statsText("stats.Overhead.Spotlight"),
		align: "right",
		sort: row => row.spotlightUsd,
		render: row => <span className="num">{formatCost(row.spotlightUsd)}</span>,
	},
];

/**
 * Failed Spotlight calls mean the cut came from the no-score fallback, not Spotlight's scorer: every comparison then
 * partly measures the fallback. Called out above the table once the failure rate reaches the warning rate.
 */
function FailureCallout({ overhead }: { overhead: SpotlightOverhead }) {
	const rate = overhead.failureRate;
	if (rate === null) return null;
	const tone = errorRateTone(rate);
	if (tone === "ok") return null;
	const waitedMs = overhead.failedWaitMs;
	const unsigned = overhead.failureCauses.find(c => c.cause === "no_credential");
	return (
		<div className="spot-callout" data-tone={tone} role="note">
			<TriangleAlert size={16} aria-hidden="true" />
			<div>
				<div className="spot-callout-head">
					<span className="num">{formatShare(rate)}</span>{" "}
					{statsText("stats.Overhead.OfResultsThatCalledSpotlightFailed")}
				</div>
				<p className="spot-callout-copy">
					{statsText("stats.Overhead.AFailedOrTimedOutCallLeaves")}
					{waitedMs > 0 && (
						<>
							{" "}
							{statsText("stats.Overhead.ToolCallsWaited")}{" "}
							<span className="num">{formatDurationMs(waitedMs)}</span>{" "}
							{statsText("stats.Overhead.OnThoseFailures")}
						</>
					)}
					{unsigned && (
						<>
							{" "}
							<span className="num">{formatShare(unsigned.share)}</span>{" "}
							{statsText("stats.Overhead.HadNoStencilSignInRun")} <code>/login</code>{" "}
							{statsText("stats.Overhead.AndChooseStencilOrSet")} <code>STENCIL_API_KEY</code>
							{statsText("stats.Overhead.ToRestoreRanking")}
						</>
					)}
				</p>
			</div>
		</div>
	);
}

/** What shaping costs in latency, reliability and Spotlight's bill. */
export function Overhead({ stats, stale }: { stats: SpotlightDashboardStats; stale: boolean }) {
	const { overhead } = stats;
	const rows = overhead.results > 0 ? [overhead] : [];
	return (
		<Card
			index={3}
			title={statsText("stats.Overhead.Overhead")}
			description={statsText("stats.Overhead.WhatShapingCostsSpotlightFailuresAddedLatency")}
			flush
			stale={stale}
			footer={statsText("stats.Overhead.EveryEvaluatedResultCountsHeldOutOnes")}
		>
			{overhead.results > 0 && <FailureCallout overhead={overhead} />}
			<Table
				rows={rows}
				rowKey={() => "overhead"}
				columns={COLUMNS}
				dense
				empty={<div className="empty">{statsText("stats.FetchBack.NoEvaluatedResultsInThisRange")}</div>}
			/>
		</Card>
	);
}
