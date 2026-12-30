import { statsText } from "../i18n";
import { Fragment, type ReactNode, useState } from "react";
import { formatCompact, formatInteger } from "../data/formatters";
import type { SpotlightDashboardStats, SpotlightSizeBin, SpotlightStepCell, SpotlightTool } from "../types";
import { Card } from "../ui";
import { MoreTools } from "./chips";
import { foldTools, formatInterval, formatShare, SIZE_BINS, toolIcon, toolsBySaving } from "./meta";

/** Under this many cuts a cell's share swings on a handful of fetch-backs: it renders dimmed. */
const THIN_CUTS = 10;

/** Tint of a cell kept entirely (or lost entirely, or worse); the rest scale with the distance from half kept. */
const MAX_TINT = 30;
const MIN_TINT = 4;

/** Σ over a step's sizes, for its "all sizes" column. */
interface StepTotal {
	cuts: number;
	savedTokens: number;
	excessTokens: number;
}

interface StepRow {
	steps: string;
	bySize: Map<SpotlightSizeBin, SpotlightStepCell>;
	total: StepTotal;
}

/** Steps of one tool, the biggest saving first and `other` last. */
function stepRows(cells: readonly SpotlightStepCell[], tool: SpotlightTool): StepRow[] {
	const rows = new Map<string, StepRow>();
	for (const cell of cells) {
		if (cell.tool !== tool) continue;
		let row = rows.get(cell.steps);
		if (row === undefined) {
			row = { steps: cell.steps, bySize: new Map(), total: { cuts: 0, savedTokens: 0, excessTokens: 0 } };
			rows.set(cell.steps, row);
		}
		row.bySize.set(cell.size, cell);
		row.total.cuts += cell.cuts;
		row.total.savedTokens += cell.savedTokens;
		row.total.excessTokens += cell.excessTokens;
	}
	return [...rows.values()].sort(
		(a, b) => Number(a.steps === "other") - Number(b.steps === "other") || b.total.savedTokens - a.total.savedTokens,
	);
}

/** Green above half the saving kept, red below; strength grows toward all or nothing. */
function KeptCell({
	kept,
	cuts,
	title,
	children,
}: {
	kept: number | null;
	cuts: number;
	title: string;
	children: ReactNode;
}) {
	if (kept === null) {
		return (
			<div className="spot-econ-cell" data-empty="true" title={title}>
				<span className="dim">{statsText("stats.Steps.NoSaving")}</span>
			</div>
		);
	}
	// keptShare goes negative when the excess fetch-back outweighs the saving: as red as a total loss.
	const tint = MIN_TINT + Math.min(1, Math.abs(kept - 0.5) * 2) * (MAX_TINT - MIN_TINT);
	return (
		<div
			className="spot-econ-cell"
			data-tone={kept >= 0.5 ? "ok" : "bad"}
			data-thin={cuts < THIN_CUTS}
			style={{ "--tint": `${tint}%` }}
			title={title}
		>
			<span className="spot-econ-net num">
				{formatShare(kept)}
				<span className="spot-steps-unit"> {statsText("stats.Steps.Kept")}</span>
			</span>
			<dl className="spot-econ-facts">{children}</dl>
		</div>
	);
}

/** Tool × shaping steps × cut size: how much of each kind of cut's saving stays saved after fetch-backs. */
export function Steps({ stats, stale }: { stats: SpotlightDashboardStats; stale: boolean }) {
	const [expanded, setExpanded] = useState(false);
	const all = toolsBySaving(stats).flatMap(tool => {
		const rows = stepRows(stats.steps, tool);
		return rows.length === 0 ? [] : [{ tool, rows }];
	});
	const { listed, rest } = foldTools(all);
	const tools = expanded ? all : listed;

	return (
		<Card
			index={5}
			title={statsText("stats.Steps.WhichCutsPay")}
			description={statsText("stats.Steps.ShareOfEachKindOfCutS")}
			actions={
				<span className="spot-econ-scale" aria-hidden="true">
					<span className="num">0%</span>
					<span className="spot-econ-ramp" />
					<span className="num">{statsText("stats.Steps.100Kept")}</span>
				</span>
			}
			stale={stale}
			footer={statsText("stats.Steps.ScoredAndScoreFreeCutsKeptSaved", { v0: THIN_CUTS })}
		>
			{tools.length === 0 ? (
				<div className="empty">{statsText("stats.Economics.NoShortenedResultsInThisRange")}</div>
			) : (
				<>
					<div className="spot-steps-scroll">
						<table className="spot-econ spot-steps">
							<thead>
								<tr>
									<th scope="col">{statsText("stats.ResultsFeed.Steps")}</th>
									{SIZE_BINS.map(size => (
										<th key={size} scope="col" className="num">
											{size} <span className="dim">{statsText("stats.Economics.Saved")}</span>
										</th>
									))}
									<th scope="col">{statsText("stats.Steps.AllSizes")}</th>
								</tr>
							</thead>
							<tbody>
								{tools.map(({ tool, rows }) => {
									const Icon = toolIcon(tool);
									return (
										<Fragment key={tool}>
											<tr className="spot-steps-tool">
												<th scope="rowgroup" colSpan={SIZE_BINS.length + 2}>
													<span className="row spot-econ-tool">
														<Icon size={13} aria-hidden="true" />
														{tool}
													</span>
												</th>
											</tr>
											{rows.map(row => {
												const { total } = row;
												const totalKept =
													total.savedTokens > 0
														? (total.savedTokens - total.excessTokens) / total.savedTokens
														: null;
												return (
													<tr key={row.steps}>
														<th scope="row" className="spot-steps-name" title={row.steps}>
															{row.steps}
														</th>
														{SIZE_BINS.map(size => {
															const cell = row.bySize.get(size);
															if (cell === undefined || cell.cuts === 0) {
																return (
																	<td key={size}>
																		<div className="spot-econ-cell" data-empty="true">
																			<span className="dim">–</span>
																		</div>
																	</td>
																);
															}
															const interval = formatInterval(cell.fetchBackRate, formatShare);
															return (
																<td key={size}>
																	<KeptCell
																		kept={cell.keptShare}
																		cuts={cell.cuts}
																		title={[
																			statsText("stats.Steps.SavedCuts", {
																				v0: tool,
																				v1: row.steps,
																				v2: size,
																				v3: formatInteger(cell.cuts),
																			}),
																			statsText("stats.Steps.SavedFetchedBackBeyondTheBaseline", {
																				v0: formatCompact(cell.savedTokens),
																				v1: formatCompact(cell.recoveredTokens),
																				v2: formatCompact(cell.excessTokens),
																			}),
																			statsText("stats.Steps.FetchedBackAfterOfCuts", {
																				v0: formatShare(cell.fetchBackRate.value),
																				v1: interval === "" ? "" : ` (${interval})`,
																			}),
																		].join("\n")}
																	>
																		<div>
																			<dt>{statsText("stats.Economics.CutsLabel")}</dt>
																			<dd className="num">{formatInteger(cell.cuts)}</dd>
																		</div>
																		<div>
																			<dt>{statsText("stats.Hero.FetchedBack")}</dt>
																			<dd className="num">
																				{formatShare(cell.fetchBackRate.value)}
																			</dd>
																		</div>
																	</KeptCell>
																</td>
															);
														})}
														<td>
															<KeptCell
																kept={totalKept}
																cuts={total.cuts}
																title={statsText("stats.Steps.CutsSavedFetchedBackBeyondTheBaseline", {
																	v0: tool,
																	v1: row.steps,
																	v2: formatInteger(total.cuts),
																	v3: formatCompact(total.savedTokens),
																	v4: formatCompact(total.excessTokens),
																})}
															>
																<div>
																	<dt>{statsText("stats.Economics.CutsLabel")}</dt>
																	<dd className="num">{formatInteger(total.cuts)}</dd>
																</div>
																<div>
																	<dt>{statsText("stats.Economics.Saved")}</dt>
																	<dd className="num">{formatCompact(total.savedTokens)}</dd>
																</div>
															</KeptCell>
														</td>
													</tr>
												);
											})}
										</Fragment>
									);
								})}
							</tbody>
						</table>
					</div>
					{rest.length > 0 && (
						<MoreTools
							hidden={rest.map(item => item.tool)}
							expanded={expanded}
							onToggle={() => setExpanded(value => !value)}
						/>
					)}
				</>
			)}
		</Card>
	);
}
