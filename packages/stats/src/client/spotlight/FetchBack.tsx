import { statsText } from "../i18n";
import { useState } from "react";
import { DotWhisker, type DotWhiskerMark, type DotWhiskerRow } from "../charts";
import { formatInteger } from "../data/formatters";
import type {
	SpotlightCutGroup,
	SpotlightDashboardStats,
	SpotlightFetchBackCell,
	SpotlightGapCount,
	SpotlightTool,
} from "../types";
import { Card } from "../ui";
import { GroupLegend, MoreTools } from "./chips";
import { CUT_GROUP, CUT_GROUPS, foldTools, formatShare, GAP_BINS, toolIcon, toolsBySaving } from "./meta";

/** Vertical spread of a row's marks, so overlapping intervals stay readable. */
const MARK_OFFSET: Record<SpotlightCutGroup, number> = {
	applied: -12,
	scoreFree: -6,
	holdout: 0,
	gated: 6,
	reference: 12,
};

/** What a scored cut's rate is read against, in the row's small print: the score-free cut, then the baselines. */
const COMPARISONS: readonly SpotlightCutGroup[] = ["scoreFree", "holdout", "reference"];

/** Groups the gap histogram counts (`SpotlightGapCount` fields). */
type GapGroup = "applied" | "holdout";
const GAP_GROUPS: readonly GapGroup[] = ["applied", "holdout"];

const FETCH_BACK_RULE = statsText("stats.FetchBack.OneRuleForEveryGroupWithin12");

export interface FetchBackProps {
	stats: SpotlightDashboardStats;
	stale: boolean;
}

/** Fetch-back rate per tool: the scored cut against the score-free one, the random holdout and the unchanged results. */
export function FetchBack({ stats, stale }: FetchBackProps) {
	const [expanded, setExpanded] = useState(false);
	const cells = new Map<string, SpotlightFetchBackCell>();
	for (const cell of stats.fetchBack) cells.set(`${cell.tool}/${cell.group}`, cell);
	const measured = new Set(stats.fetchBack.filter(cell => cell.results > 0).map(cell => cell.tool));
	const { listed, rest } = foldTools(toolsBySaving(stats).filter(tool => measured.has(tool)));
	// Only reads were gated, and only while pi's former edit gate ran: the legend names the group where it has results.
	const legend = CUT_GROUPS.filter(
		group => group !== "gated" || stats.fetchBack.some(cell => cell.group === "gated" && cell.results > 0),
	);

	const rows: DotWhiskerRow[] = [];
	for (const tool of expanded ? [...listed, ...rest] : listed) {
		const Icon = toolIcon(tool);
		const groups = CUT_GROUPS.flatMap(group => {
			const cell = cells.get(`${tool}/${group}`);
			return cell !== undefined && cell.results > 0 ? [cell] : [];
		});
		if (groups.length === 0) continue;
		const byGroup = new Map(groups.map(cell => [cell.group, cell]));
		const applied = byGroup.get("applied");
		const marks: DotWhiskerMark[] = groups.map(cell => ({
			key: cell.group,
			...cell.rate,
			color: CUT_GROUP[cell.group].color,
			shape: CUT_GROUP[cell.group].shape,
			offset: MARK_OFFSET[cell.group],
			title: statsText("stats.FetchBack.OfResultsInSessions", {
				v0: CUT_GROUP[cell.group].label,
				v1: formatShare(cell.rate.value),
				v2: formatInteger(cell.results),
				v3: formatInteger(cell.sessions),
			}),
		}));
		rows.push({
			key: tool,
			label: (
				<span className="spot-fb-tool" title={tool}>
					<Icon size={13} aria-hidden="true" />
					<span className="spot-fb-tool-name">{tool}</span>
				</span>
			),
			marks,
			figure: (
				<span style={{ color: CUT_GROUP.applied.color }} title={CUT_GROUP.applied.rule}>
					{applied === undefined ? "–" : formatShare(applied.rate.value)}
				</span>
			),
			detail: (
				<>
					{COMPARISONS.map((group, i) => {
						const cell = byGroup.get(group);
						return (
							<span key={group} title={`${CUT_GROUP[group].label}: ${CUT_GROUP[group].rule}`}>
								{i > 0 && " · "}
								<span className="spot-fb-detail" data-group={group}>
									{cell === undefined ? "–" : formatShare(cell.rate.value)}
								</span>
							</span>
						);
					})}
				</>
			),
		});
	}

	return (
		<Card
			index={3}
			title={statsText("stats.FetchBack.DoesTheAgentComeBackForIt")}
			description={statsText("stats.FetchBack.ShareOfResultsTheAgentFetchedMore")}
			stale={stale}
			footer={statsText("stats.FetchBack.HeldOutResultsAreTheTrueCounterfactual", { v0: FETCH_BACK_RULE })}
		>
			{rows.length === 0 ? (
				<div className="empty">{statsText("stats.FetchBack.NoEvaluatedResultsInThisRange")}</div>
			) : (
				<div className="spot-fb">
					<GroupLegend groups={legend} />
					<DotWhisker rows={rows} format={formatShare} formatTick={v => `${Math.round(v * 100)}%`} />
					{rest.length > 0 && (
						<MoreTools hidden={rest} expanded={expanded} onToggle={() => setExpanded(value => !value)} />
					)}
				</div>
			)}
		</Card>
	);
}

/** Fetch-backs per gap bin as each group's share of its own fetch-backs (the groups differ in size). */
function GapPanel({ tool, counts }: { tool: SpotlightTool; counts: readonly SpotlightGapCount[] }) {
	const Icon = toolIcon(tool);
	const byBin = new Map(counts.map(c => [c.gap, c]));
	let applied = 0;
	let holdout = 0;
	for (const c of counts) {
		applied += c.applied;
		holdout += c.holdout;
	}
	const totals: Record<GapGroup, number> = { applied, holdout };
	let top = 0;
	for (const c of counts) {
		if (applied > 0) top = Math.max(top, c.applied / applied);
		if (holdout > 0) top = Math.max(top, c.holdout / holdout);
	}

	return (
		<section className="spot-gap" aria-label={statsText("stats.FetchBack.FetchBackGaps", { v0: tool })}>
			<h3 className="spot-panel-title row spot-gap-title">
				<Icon size={13} aria-hidden="true" />
				{tool}
				<span className="dim">
					<span className="num">{formatInteger(applied)}</span> {statsText("stats.FetchBack.Shortened")}{" "}
					<span className="num">{formatInteger(holdout)}</span> {statsText("stats.FetchBack.HeldOut")}
				</span>
			</h3>
			{applied + holdout === 0 ? (
				<div className="spot-gap-empty dim">{statsText("stats.FetchBack.NoFetchBacks")}</div>
			) : (
				<div className="spot-gap-bins">
					{GAP_BINS.map(bin => {
						const count = byBin.get(bin);
						return (
							<div key={bin} className="spot-gap-bin">
								<div className="spot-gap-bars">
									{GAP_GROUPS.map(group => {
										const n = count?.[group] ?? 0;
										const total = totals[group];
										const share = total > 0 ? n / total : 0;
										const noun =
											bin === "1" ? statsText("stats.FetchBack.Call") : statsText("stats.Coverage.Calls");
										return (
											<span
												key={group}
												className="spot-gap-bar"
												data-group={group}
												data-empty={total === 0}
												title={statsText("stats.FetchBack.LaterOfFetchBacks", {
													v0: bin,
													v1: noun,
													v2: formatInteger(n),
													v3: formatInteger(total),
													v4: CUT_GROUP[group].label.toLowerCase(),
												})}
											>
												{total > 0 && <span className="spot-gap-value num">{formatShare(share)}</span>}
												<span
													className="spot-gap-fill"
													style={{ height: `${top > 0 ? (share / top) * 100 : 0}%` }}
												/>
											</span>
										);
									})}
								</div>
								<span className="spot-gap-label num">{bin}</span>
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}

/** How many calls after the cut the agent fetched back, per tool, shortened against held out. */
export function FetchBackGaps({ stats, stale }: FetchBackProps) {
	const [expanded, setExpanded] = useState(false);
	const counted = new Set(stats.gaps.map(count => count.tool));
	const { listed, rest } = foldTools(toolsBySaving(stats).filter(tool => counted.has(tool)));
	return (
		<Card
			index={3}
			title={statsText("stats.FetchBack.HowSoonItComesBack")}
			description={statsText("stats.FetchBack.CallsBetweenAResultAndTheFirst")}
			stale={stale}
			footer={statsText("stats.FetchBack.BarsAreEachGroupSShareOf")}
		>
			{listed.length === 0 ? (
				<div className="empty">{statsText("stats.FetchBack.NoFetchBacksInThisRange")}</div>
			) : (
				<>
					<GroupLegend groups={GAP_GROUPS} />
					<div className="spot-gaps">
						{(expanded ? [...listed, ...rest] : listed).map(tool => (
							<GapPanel key={tool} tool={tool} counts={stats.gaps.filter(c => c.tool === tool)} />
						))}
					</div>
					{rest.length > 0 && (
						<MoreTools hidden={rest} expanded={expanded} onToggle={() => setExpanded(value => !value)} />
					)}
				</>
			)}
		</Card>
	);
}
