import { statsText } from "../i18n";
import { useMemo, useState } from "react";
import { type ChartSeries, Legend, TimeChart, Waterfall, type WaterfallStep } from "../charts";
import { formatCompact, formatCost, formatInteger } from "../data/formatters";
import { bucketAxis, rangeMeta } from "../data/range";
import { densify } from "../data/series";
import type { SpotlightAdjustedTool, SpotlightDashboardStats, SpotlightToolRow, TimeRange } from "../types";
import { Card, Segmented } from "../ui";
import {
	bucketNoun,
	formatInterval,
	formatShare,
	formatSignedCompact,
	formatSignedCost,
	foldTools,
	OTHER_TOOLS,
	RECOVERY_KIND,
	RECOVERY_KINDS,
	toolIcon,
} from "./meta";

type Unit = "tokens" | "usd";

const UNIT_OPTIONS = [
	{ value: "tokens", label: statsText("stats.Errors.Tokens") },
	{ value: "usd", label: "$" },
] as const;

function UnitToggle({ value, onChange }: { value: Unit; onChange: (unit: Unit) => void }) {
	return (
		<Segmented
			size="sm"
			aria-label={statsText("stats.Savings.Unit")}
			options={UNIT_OPTIONS}
			value={value}
			onChange={onChange}
		/>
	);
}

export interface SavingsProps {
	stats: SpotlightDashboardStats;
	range: TimeRange;
	stale: boolean;
}

/** Cumulative gross vs net per bucket, with what recoveries took back hanging below zero. */
export function SavingsOverTime({ stats, range, stale }: SavingsProps) {
	const [unit, setUnit] = useState<Unit>("tokens");
	const meta = rangeMeta(range);

	const chart = useMemo(() => {
		const buckets = bucketAxis(
			range,
			stats.series.map(b => b.timestamp),
			meta.bucketMs,
		);
		const usd = unit === "usd";
		const saved = densify(stats.series, buckets, b => (usd ? b.savedUsd : b.savedTokens));
		const net = densify(stats.series, buckets, b => (usd ? b.netUsd : b.netTokens));
		let grossRun = 0;
		let netRun = 0;
		const series: ChartSeries[] = [
			{
				key: "gross",
				label: statsText("stats.Savings.GrossCumulative"),
				color: "var(--spot-gross)",
				kind: "area",
				values: saved.map(v => (grossRun += v)),
			},
			{
				key: "clawback",
				label: usd
					? statsText("stats.Savings.RecoveriesSpotlightCost")
					: statsText("stats.Compounding.FetchedBack"),
				color: "var(--spot-clawback)",
				kind: "bars",
				values: saved.map((v, i) => net[i] - v),
			},
			{
				key: "net",
				label: statsText("stats.Savings.NetOfEveryFetchBackCumulative"),
				color: "var(--spot-net)",
				kind: "line",
				values: net.map(v => (netRun += v)),
			},
		];
		return { buckets, series };
	}, [stats.series, range, meta.bucketMs, unit]);

	const format = unit === "usd" ? formatSignedCost : formatSignedCompact;
	return (
		<Card
			index={1}
			title={statsText("stats.Gain.SavingsOverTime")}
			description={statsText("stats.Savings.RunningGrossAndNetPerWhatRecoveries", { v0: bucketNoun(meta.bucketMs) })}
			actions={<UnitToggle value={unit} onChange={setUnit} />}
			stale={stale}
			footer={
				unit === "usd"
					? statsText("stats.Savings.DollarsPriceEachSavedTokenAtThe")
					: statsText("stats.Savings.GrossIsWhatTheCutsRemovedAgainst")
			}
		>
			<div className="spot-chart-legend">
				<Legend items={chart.series.map(s => ({ key: s.key, label: s.label, color: s.color }))} />
			</div>
			<TimeChart
				buckets={chart.buckets}
				bucketMs={meta.bucketMs}
				series={chart.series}
				stacked={false}
				// Tall enough to sit level with the bridge and per-tool list beside it.
				height={480}
				format={format}
				formatTooltip={
					unit === "usd" ? formatSignedCost : v => (v < 0 ? `−${formatInteger(-v)}` : formatInteger(v))
				}
				showTotal={false}
				emptyLabel={statsText("stats.Savings.NoShortenedResultsInThisRange")}
			/>
		</Card>
	);
}

/** Bridge from gross to the holdout-adjusted net: every way the saving was undone, and what would have come back anyway. */
export function WhereSavingsWent({ stats, stale }: Omit<SavingsProps, "range">) {
	const [unit, setUnit] = useState<Unit>("tokens");
	const { gross, clawback, compounding, adjusted } = stats;

	const steps = useMemo((): WaterfallStep[] => {
		const usd = unit === "usd";
		const top = usd ? compounding.savedUsd : gross.savedTokens;
		const share = (v: number) => (top > 0 ? formatShare(v / top) : "");
		const kindSteps = RECOVERY_KINDS.map((kind): WaterfallStep => {
			const totals = clawback.byKind[kind];
			const value = usd ? totals.usd : totals.tokens;
			return {
				key: kind,
				label: (
					<>
						<span className="spot-step-swatch" style={{ background: RECOVERY_KIND[kind].color }} />
						{RECOVERY_KIND[kind].plural}
						<span className="dim num">{formatInteger(totals.events)}</span>
					</>
				),
				kind: "delta",
				value: -value,
				color: RECOVERY_KIND[kind].color,
				note: share(value),
				title: RECOVERY_KIND[kind].rule,
			};
		});
		const steps: WaterfallStep[] = [
			{
				key: "gross",
				label: usd ? statsText("stats.Savings.GrossSaved") : statsText("stats.Hero.GrossVsPlain"),
				kind: "total",
				value: top,
				color: "var(--spot-gross)",
				title: usd
					? statsText("stats.Savings.AvoidedContextPricedAtEachLaterRequest")
					: statsText("stats.Hero.PlainShortenedTokensOverShortenedResultsA"),
			},
			...kindSteps,
		];
		if (usd) {
			steps.push(
				{
					key: "turns",
					label: (
						<>
							<span className="spot-step-swatch" style={{ background: "var(--spot-turns)" }} />
							{statsText("stats.Savings.ExtraTurns")}
							<span className="dim num">{formatInteger(clawback.turns)}</span>
						</>
					),
					kind: "delta",
					value: -clawback.turnsUsd,
					color: "var(--spot-turns)",
					note: share(clawback.turnsUsd),
					title: statsText("stats.Savings.ProviderCostOfRequestsThatIssuedNothing"),
				},
				{
					key: "spotlight",
					label: (
						<>
							<span className="spot-step-swatch" style={{ background: "var(--spot-cost)" }} />
							{statsText("stats.ResultsFeed.SpotlightCost")}
						</>
					),
					kind: "delta",
					value: -compounding.spotlightUsd,
					color: "var(--spot-cost)",
					note: share(compounding.spotlightUsd),
					title: statsText("stats.Savings.SpotlightSOwnScoringBill"),
				},
			);
		}
		// What the net does not charge the cuts: their fetch-backs the holdout baseline explains, plus fetch-backs of
		// results shaping left whole (all of it without holdouts).
		const unadjusted = usd ? compounding.netUsd : clawback.netTokens;
		const adjustedNet = usd ? adjusted.netUsd.value : adjusted.netTokens.value;
		if (adjustedNet !== null) {
			const anyway = adjustedNet - unadjusted;
			steps.push({
				key: "anyway",
				label: (
					<>
						<span className="spot-step-swatch" style={{ background: "var(--spot-anyway)" }} />
						{statsText("stats.Savings.BackAnyway")}
					</>
				),
				kind: "delta",
				value: anyway,
				color: "var(--spot-anyway)",
				note: share(anyway),
				title: statsText("stats.Savings.FetchBacksThatAreNotTheCuts"),
			});
		}
		const net = adjustedNet ?? unadjusted;
		steps.push({
			key: "net",
			label:
				adjustedNet === null
					? statsText("stats.Savings.NetNoHoldoutBaselineYet")
					: statsText("stats.ResultsFeed.Net"),
			kind: "total",
			value: net,
			color: "var(--spot-net-fill)",
			note: share(net),
		});
		return steps;
	}, [unit, gross, clawback, compounding, adjusted]);

	return (
		<Card
			index={2}
			title={statsText("stats.Savings.WhereTheSavingsWent")}
			description={statsText("stats.Savings.GrossMinusEachWayHiddenOutputCame")}
			actions={<UnitToggle value={unit} onChange={setUnit} />}
			stale={stale}
			footer={
				unit === "usd"
					? statsText("stats.Savings.RecoveriesArePricedAsCarriedContextExtra")
					: statsText("stats.Savings.RecoveredTokensAreTheFullResultsOf", {
							v0: formatInteger(adjusted.minHoldouts),
						})
			}
		>
			<Waterfall steps={steps} format={unit === "usd" ? formatCost : formatCompact} />
			<div className="spot-by-tool">
				<div className="section-label">{statsText("stats.Savings.NetByToolTokens")}</div>
				<ToolNetList byTool={gross.byTool} adjusted={adjusted.byTool} />
			</div>
		</Card>
	);
}

/** Tools the net-by-tool list names before folding the rest into `other`. */
const NET_LIST_TOOLS = 3;

/** One row of the net-by-tool list: a tool, or the folded rest summed. */
interface ToolNetRow {
	tool: string;
	totals: SpotlightToolRow;
	excess: number | null;
	title: string | undefined;
}

/**
 * Each tool's gross as a bar, its fetch-back beyond the holdout baseline hatched off the end: what is left solid is the
 * tool's net. The top tools by saving are listed; the rest fold into one `other` row.
 */
function ToolNetList({
	byTool,
	adjusted,
}: {
	byTool: readonly SpotlightToolRow[];
	adjusted: readonly SpotlightAdjustedTool[];
}) {
	const adjustedByTool = new Map(adjusted.map(row => [row.tool, row]));
	// Fewer rows than other cards: the list sits under the waterfall, beside the savings chart it should not outgrow.
	const { listed, rest } = foldTools(byTool, NET_LIST_TOOLS);
	const rows: ToolNetRow[] = listed.map(totals => {
		const row = adjustedByTool.get(totals.tool);
		const excessInterval = row === undefined ? "" : formatInterval(row.excessTokens, formatCompact);
		const baseline = row?.baselinePerCut.value ?? null;
		return {
			tool: totals.tool,
			totals,
			excess: row?.excessTokens.value ?? null,
			title:
				row === undefined
					? undefined
					: [
							statsText("stats.Savings.CutsFetchedBackTokens", {
								v0: formatInteger(row.cuts),
								v1: formatCompact(row.recoveredTokens),
							}),
							baseline === null
								? statsText("stats.Savings.NoHeldOutBaselineYet")
								: statsText("stats.Savings.HeldOutResultsGetEachFetchedBack", {
										v0: formatInteger(row.holdouts),
										v1: formatCompact(baseline),
									}),
							excessInterval === ""
								? ""
								: statsText("stats.Savings.BeyondTheBaseline90", { v0: excessInterval }),
						]
							.filter(Boolean)
							.join("\n"),
		};
	});
	if (rest.length > 0) {
		const totals: SpotlightToolRow = {
			tool: OTHER_TOOLS,
			results: 0,
			shaped: 0,
			inTokens: 0,
			plainTokens: 0,
			outTokens: 0,
			savedTokens: 0,
			fullSavedTokens: 0,
		};
		let excess: number | null = null;
		for (const row of rest) {
			totals.results += row.results;
			totals.shaped += row.shaped;
			totals.savedTokens += row.savedTokens;
			const own = adjustedByTool.get(row.tool)?.excessTokens.value ?? null;
			if (own !== null) excess = (excess ?? 0) + own;
		}
		rows.push({
			tool: OTHER_TOOLS,
			totals,
			excess,
			title: statsText("stats.Savings.MoreTools", {
				v0: formatInteger(rest.length),
				v1: rest.map(row => row.tool).join(", "),
			}),
		});
	}
	const top = Math.max(0, ...rows.map(row => row.totals.savedTokens));
	return (
		<ul className="spot-tool-net">
			{rows.map(({ tool, totals, excess, title }) => {
				const net = excess === null ? null : totals.savedTokens - excess;
				const Icon = toolIcon(tool);
				// A tool whose cuts showed more than plain nets below zero: no bar.
				const width = top > 0 ? (Math.max(0, totals.savedTokens) / top) * 100 : 0;
				const excessShare =
					excess !== null && totals.savedTokens > 0 ? Math.min(1, excess / totals.savedTokens) : 0;
				return (
					<li key={tool} className="spot-tool-net-row" title={title}>
						<div className="row spot-tool-net-head">
							<Icon size={13} aria-hidden="true" />
							<span className="cell-primary">{tool}</span>
							<span className="dim num">
								{formatInteger(totals.shaped)} {statsText("stats.Hero.Of")} {formatInteger(totals.results)}{" "}
								{statsText("stats.Savings.Shortened")}
							</span>
							<span
								className="spot-tool-net-value num"
								title={net === null ? statsText("stats.Savings.NoHoldoutBaselineYet") : undefined}
							>
								{formatSignedCompact(net ?? totals.savedTokens)}
							</span>
						</div>
						<div className="spot-tool-net-track" aria-hidden="true">
							<span className="spot-tool-net-bar" style={{ width: `${width}%` }}>
								<span className="spot-tool-net-excess" style={{ width: `${excessShare * 100}%` }} />
							</span>
						</div>
						<div className="micro spot-tool-net-detail">
							{formatSignedCompact(totals.savedTokens)} {statsText("stats.Savings.Gross")}
							{excess !== null && (
								<>
									{" "}
									− {formatCompact(excess)} {statsText("stats.Savings.BeyondBaseline")}
								</>
							)}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
