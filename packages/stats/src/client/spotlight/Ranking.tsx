import { statsText } from "../i18n";
import { DotWhisker, type DotWhiskerMark, type DotWhiskerRow } from "../charts";
import { formatCompact, formatInteger } from "../data/formatters";
import type { SpotlightDashboardStats, SpotlightHeatPosition, SpotlightRankingCell } from "../types";
import { Card } from "../ui";
import { GroupLegend } from "./chips";
import { CUT_GROUP, formatInterval } from "./meta";

type RankingGroup = SpotlightRankingCell["group"];

/** Scored cuts first (the figure), then what they are read against. */
const GROUPS: readonly RankingGroup[] = ["applied", "scoreFree", "holdout"];

const MARK_OFFSET: Record<RankingGroup, number> = { applied: -7, scoreFree: 0, holdout: 7 };

interface Measure {
	key: "auc" | "topLift" | "keptLift";
	title: string;
	/** What the chance line means for this measure. */
	chanceLabel: string;
	chance: number;
	rule: string;
	format: (value: number) => string;
}

const MEASURES: readonly Measure[] = [
	{
		key: "auc",
		title: statsText("stats.Ranking.HeatRanksNeededLinesHigher"),
		chanceLabel: statsText("stats.Ranking.AUCChance05"),
		chance: 0.5,
		rule: statsText("stats.Ranking.PANeededLineIsHotterThan"),
		format: v => v.toFixed(2),
	},
	{
		key: "topLift",
		title: statsText("stats.Ranking.HottestTenthHoldsThem"),
		chanceLabel: statsText("stats.Ranking.LiftChance10"),
		chance: 1,
		rule: statsText("stats.Ranking.NeededLineRateAmongEachResultS"),
		format: v => `${v.toFixed(2)}×`,
	},
	{
		key: "keptLift",
		title: statsText("stats.Ranking.TheCutKeepsThem"),
		chanceLabel: statsText("stats.Ranking.LiftRandomCut10"),
		chance: 1,
		rule: statsText("stats.Ranking.ShareOfNeededLinesTheCutKept"),
		format: v => `${v.toFixed(2)}×`,
	},
];

const NEED_SOURCES = [
	{
		key: "reread",
		label: statsText("stats.Ranking.ReadAgain"),
		rule: statsText("stats.Ranking.ALaterReadOfTheSameFile"),
	},
	{
		key: "edit",
		label: statsText("stats.Ranking.Edited"),
		rule: statsText("stats.Ranking.ALaterEditSFindTextMatched"),
	},
] as const;

/** Per-line ranking quality: Spotlight's heat and the cut against the lines the agent needed later. */
export function Ranking({ stats, stale }: { stats: SpotlightDashboardStats; stale: boolean }) {
	const { ranking } = stats;
	const cells: ReadonlyMap<RankingGroup, SpotlightRankingCell> = new Map(
		ranking.cells.map(cell => [cell.group, cell]),
	);
	const measured = GROUPS.some(group => (cells.get(group)?.results ?? 0) > 0);

	return (
		<Card
			index={4}
			title={statsText("stats.Ranking.DoesSpotlightKeepWhatTheAgentNeeds")}
			description={statsText("stats.Ranking.LinesOfAShapedReadTheAgent")}
			actions={<GroupLegend groups={GROUPS} />}
			stale={stale}
			footer={statsText("stats.Ranking.ShapedReadsWithAtLeastOneNeeded")}
		>
			{!measured ? (
				<div className="empty">{statsText("stats.Ranking.NoShapedReadWasNeededAgainIn")}</div>
			) : (
				<div className="spot-rank">
					<div className="spot-rank-panels">
						{MEASURES.map(measure => (
							<RankPanel key={measure.key} measure={measure} cells={cells} />
						))}
					</div>
					<div className="spot-rank-foot">
						<SampleTable cells={cells} />
						<PositionHeat positions={ranking.position} />
						<section className="spot-rank-sources" aria-label={statsText("stats.Ranking.HowTheNeedWasSeen")}>
							<h3 className="spot-panel-title">{statsText("stats.Ranking.HowTheNeedWasSeen")}</h3>
							<dl className="spot-facts spot-rank-facts">
								{NEED_SOURCES.map(source => (
									<div key={source.key} title={source.rule}>
										<dt>{source.label}</dt>
										<dd className="num">
											{formatInteger(ranking.sources[source.key])}
											<span className="dim"> {statsText("stats.Ranking.Results")}</span>
										</dd>
									</div>
								))}
							</dl>
						</section>
					</div>
				</div>
			)}
		</Card>
	);
}

function RankPanel({ measure, cells }: { measure: Measure; cells: ReadonlyMap<RankingGroup, SpotlightRankingCell> }) {
	const marks: DotWhiskerMark[] = GROUPS.flatMap(group => {
		const cell = cells.get(group);
		if (cell === undefined || cell.results === 0) return [];
		const estimate = cell[measure.key];
		const interval = formatInterval(estimate, measure.format);
		return [
			{
				key: group,
				...estimate,
				color: CUT_GROUP[group].color,
				shape: CUT_GROUP[group].shape,
				offset: MARK_OFFSET[group],
				title: statsText("stats.Ranking.OverResultsNeededLines", {
					v0: CUT_GROUP[group].label,
					v1: estimate.value === null ? "–" : measure.format(estimate.value),
					v2: interval === "" ? "" : ` (${interval})`,
					v3: formatInteger(cell.results),
					v4: formatInteger(cell.neededLines),
				}),
			},
		];
	});
	const applied = cells.get("applied")?.[measure.key].value ?? null;
	const rows: DotWhiskerRow[] = [
		{
			key: "reads",
			label: statsText("stats.Ranking.ShapedReads"),
			marks,
			figure: (
				<span style={{ color: CUT_GROUP.applied.color }}>{applied === null ? "–" : measure.format(applied)}</span>
			),
			detail: (
				<>
					{(["scoreFree", "holdout"] as const).map((group, i) => {
						const value = cells.get(group)?.[measure.key].value ?? null;
						return (
							<span key={group} title={CUT_GROUP[group].label}>
								{i > 0 && " · "}
								<span className="spot-fb-detail" data-group={group}>
									{value === null ? "–" : measure.format(value)}
								</span>
							</span>
						);
					})}
				</>
			),
		},
	];
	return (
		<section className="spot-rank-panel" aria-label={measure.title}>
			<h3 className="spot-panel-title" title={measure.rule}>
				{measure.title}
				<span className="spot-rank-chance">{measure.chanceLabel}</span>
			</h3>
			<DotWhisker
				rows={rows}
				guides={[{ key: "chance", value: measure.chance, color: "var(--ink-3)" }]}
				format={measure.format}
				formatTick={v => String(Number(v.toFixed(2)))}
			/>
		</section>
	);
}

/** Results and needed lines behind every cell of the panels. */
function SampleTable({ cells }: { cells: ReadonlyMap<RankingGroup, SpotlightRankingCell> }) {
	return (
		<section aria-label={statsText("stats.Ranking.SamplePerCell")}>
			<h3 className="spot-panel-title">
				{statsText("stats.Ranking.SamplePerCell")}
				<span className="spot-rank-chance">{statsText("stats.Ranking.ResultsNeededLines")}</span>
			</h3>
			<table className="spot-rank-n">
				<thead>
					<tr>
						{GROUPS.map(group => (
							<th key={group} scope="col" title={CUT_GROUP[group].rule}>
								{CUT_GROUP[group].label}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					<tr>
						{GROUPS.map(group => {
							const cell = cells.get(group);
							return (
								<td key={group} className="num" data-thin={cell !== undefined && cell.results < 20}>
									{cell === undefined || cell.results === 0 ? (
										<span className="dim">–</span>
									) : (
										<span
											title={statsText("stats.Ranking.NeededLines", { v0: formatInteger(cell.neededLines) })}
										>
											{formatInteger(cell.results)}
											<span className="dim"> · {formatCompact(cell.neededLines)}</span>
										</span>
									)}
								</td>
							);
						})}
					</tr>
				</tbody>
			</table>
		</section>
	);
}

/** Mean heat by line position. */
function PositionHeat({ positions }: { positions: readonly SpotlightHeatPosition[] }) {
	const top = Math.max(0, ...positions.map(p => p.meanHeat));
	return (
		<section className="spot-rank-pos" aria-label={statsText("stats.Ranking.MeanHeatByPosition")}>
			<h3 className="spot-panel-title">
				{statsText("stats.Ranking.MeanHeatByPosition")}
				<span className="spot-rank-chance">{statsText("stats.Ranking.09Outputs40Lines")}</span>
			</h3>
			{positions.length === 0 || top === 0 ? (
				<div className="dim spot-gap-empty">{statsText("stats.Ranking.NoHeatRecorded")}</div>
			) : (
				<>
					<div className="spot-rank-bars">
						{positions.map(p => (
							<div
								key={p.label}
								className="spot-rank-bar"
								title={statsText("stats.Ranking.MeanHeatOverLines", {
									v0: p.label,
									v1: p.meanHeat.toFixed(2),
									v2: formatInteger(p.lines),
								})}
							>
								<span className="spot-rank-bar-track">
									<span className="spot-rank-bar-value num">{p.meanHeat.toFixed(1)}</span>
									{/* The value's line (14px) stays clear above the tallest bar. */}
									<span
										className="spot-rank-bar-fill"
										style={{ height: `calc((100% - 14px) * ${p.meanHeat / top})` }}
									/>
								</span>
								{/* `line 1` → `L1`, `lines 2–3` → `L2–3`, `0–10%` → `0–10`: short enough to sit under a bar. */}
								<span className="spot-rank-bar-label num">
									{p.label.replace(/^lines? /, "L").replace(/%$/, "")}
								</span>
							</div>
						))}
					</div>
					<div className="micro spot-rank-axis">{statsText("stats.Ranking.LLineOfTheOutputThenEach")}</div>
				</>
			)}
		</section>
	);
}
