import { statsText } from "../i18n";
import { CornerDownRight, Scissors } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
	formatCompact,
	formatCost,
	formatDurationMs,
	formatElapsed,
	formatInteger,
	formatRelativeTime,
	formatTimestamp,
} from "../data/formatters";
import type { SpotlightRecoveryKind, SpotlightResultRow } from "../types";
import { Badge, Card, type Column, Drawer, KeyValues, Table } from "../ui";
import { KindBadge } from "./chips";
import { formatSignedCompact, RECOVERY_KIND, RECOVERY_KINDS, toolIcon } from "./meta";

function rowKey(row: SpotlightResultRow): string {
	return `${row.sessionFile}\u0000${row.toolCallId}`;
}

function NetCell({ value }: { value: number }) {
	return (
		<span className={value < 0 ? "num tone-bad" : value > 0 ? "num tone-ok" : "num"}>
			{formatSignedCompact(value)}
		</span>
	);
}

/** Plain → out with a bar of what survived the cut (would have, when held out). */
function ShrinkCell({ row }: { row: SpotlightResultRow }) {
	const { plainTokens, outTokens } = row;
	const kept = plainTokens > 0 ? Math.min(1, outTokens / plainTokens) : 1;
	return (
		<div
			className="spot-shrink"
			data-holdout={row.holdout}
			title={statsText("stats.ResultsFeed.PlainWouldShowTokensTheCutShaping", {
				v0: formatInteger(plainTokens),
				v1: row.holdout ? statsText("stats.ResultsFeed.WouldShow") : statsText("stats.ResultsFeed.Showed"),
				v2: formatInteger(outTokens),
				v3: formatInteger(row.inTokens),
			})}
		>
			<span className="num">
				{formatCompact(plainTokens)}
				<span className="dim"> → </span>
				{formatCompact(outTokens)}
			</span>
			<span className="spot-shrink-bar" aria-hidden="true">
				<span className="spot-shrink-kept" style={{ width: `${kept * 100}%` }} />
			</span>
		</div>
	);
}

function kindCounts(row: SpotlightResultRow): [SpotlightRecoveryKind, number][] {
	const counts = new Map<SpotlightRecoveryKind, number>();
	for (const r of row.recoveries) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
	return RECOVERY_KINDS.flatMap(kind => {
		const count = counts.get(kind);
		return count ? [[kind, count]] : [];
	});
}

const COLUMNS: Column<SpotlightResultRow>[] = [
	{
		key: "target",
		header: statsText("stats.Tools.Result"),
		width: "40%",
		sort: row => row.timestamp,
		render: row => {
			const Icon = toolIcon(row.tool);
			return (
				<div className="spot-result">
					<span className="spot-tool" title={row.tool}>
						<Icon size={14} aria-hidden="true" />
						<span className="sr-only">{row.tool}</span>
					</span>
					<div className="stack spot-result-text">
						<span className="spot-target truncate" title={row.target}>
							{row.target}
						</span>
						<span className="row spot-result-meta">
							{row.holdout && <HoldoutBadge />}
							{row.scoreFree && <ScoreFreeBadge />}
							<span className="dim" title={formatTimestamp(row.timestamp)}>
								{formatRelativeTime(row.timestamp)}
							</span>
						</span>
					</div>
				</div>
			);
		},
	},
	{
		key: "shrink",
		header: statsText("stats.ResultsFeed.PlainOut"),
		align: "right",
		sort: row => (row.plainTokens > 0 ? row.outTokens / row.plainTokens : 1),
		title: statsText("stats.ResultsFeed.WhatPiWouldHaveShownUnshapedPlain"),
		render: row => <ShrinkCell row={row} />,
	},
	{
		key: "saved",
		header: statsText("stats.Compounding.SavedLabel"),
		align: "right",
		sort: row => row.savedTokens,
		render: row =>
			row.holdout ? (
				<span className="spot-would-save" title={statsText("stats.ResultsFeed.HeldOutWhatTheCutWouldHave")}>
					<span className="dim">{statsText("stats.ResultsFeed.WouldSave")} </span>
					<span className="num">{formatSignedCompact(row.savedTokens)}</span>
				</span>
			) : (
				<span className="num">{formatSignedCompact(row.savedTokens)}</span>
			),
	},
	{
		key: "hidden",
		header: statsText("stats.ResultsFeed.HiddenLines"),
		align: "right",
		sort: row => row.hiddenLines,
		render: row =>
			row.hiddenLines > 0 ? (
				<span className="num">{formatInteger(row.hiddenLines)}</span>
			) : (
				<span className="dim">–</span>
			),
	},
	{
		key: "recoveries",
		header: statsText("stats.Compounding.FetchedBack"),
		sort: row => row.recoveries.length,
		render: row => {
			const counts = kindCounts(row);
			return counts.length === 0 ? (
				<span className="dim" title={statsText("stats.ResultsFeed.NothingFetchedBack")}>
					–
				</span>
			) : (
				<span className="row spot-kinds">
					{counts.map(([kind, count]) => (
						<KindBadge key={kind} kind={kind} count={count} />
					))}
				</span>
			);
		},
	},
	{
		key: "net",
		header: statsText("stats.ResultsFeed.Net"),
		align: "right",
		sort: row => row.netTokens,
		title: statsText("stats.ResultsFeed.SavedTokensMinusTheTokensOfThe"),
		render: row =>
			row.holdout ? (
				<span className="dim" title={statsText("stats.ResultsFeed.HeldOutTheModelSawTheWhole")}>
					–
				</span>
			) : (
				<NetCell value={row.netTokens} />
			),
	},
];

function HoldoutBadge() {
	return (
		<span title={statsText("stats.ResultsFeed.HeldOutAtRandomTheModelSaw")}>
			<Badge>{statsText("stats.FetchBack.HeldOut")}</Badge>
		</span>
	);
}

function ScoreFreeBadge() {
	return (
		<span title={statsText("stats.ResultsFeed.ARandomCoinSkippedSpotlightTheNo")}>
			<Badge>{statsText("stats.ResultsFeed.ScoreFree")}</Badge>
		</span>
	);
}

/** The 60 newest shortened results; a row opens its recovery timeline. */
export function ResultsFeed({ rows, stale }: { rows: readonly SpotlightResultRow[]; stale: boolean }) {
	const [selected, setSelected] = useState<string | null>(null);
	const close = useCallback(() => setSelected(null), []);
	const current = useMemo(() => rows.find(row => rowKey(row) === selected) ?? null, [rows, selected]);

	return (
		<>
			<Card
				index={6}
				title={statsText("stats.ResultsFeed.RecentResults")}
				description={statsText("stats.ResultsFeed.TheNewestShortenedAndHeldOutTool")}
				flush
				stale={stale}
				footer={statsText("stats.ResultsFeed.SavedIsWhatPlainWouldHaveShown")}
			>
				<Table
					rows={rows}
					rowKey={rowKey}
					columns={COLUMNS}
					onRowClick={row => setSelected(rowKey(row))}
					selectedKey={selected}
					limit={15}
					empty={<div className="empty">{statsText("stats.ResultsFeed.NoShortenedOrHeldOutResultsIn")}</div>}
				/>
			</Card>
			<RecoveryDrawer row={current} onClose={close} />
		</>
	);
}

function RecoveryDrawer({ row, onClose }: { row: SpotlightResultRow | null; onClose: () => void }) {
	if (row === null) return null;
	const Icon = toolIcon(row.tool);
	const recovered = row.savedTokens - row.netTokens;
	return (
		<Drawer
			open
			onClose={onClose}
			width={600}
			title={
				<span className="spot-drawer-title" title={row.target}>
					{row.target}
				</span>
			}
			subtitle={
				<span className="row spot-drawer-subtitle">
					<Icon size={13} aria-hidden="true" />
					{row.tool}
					{row.holdout && <HoldoutBadge />}
					{row.scoreFree && <ScoreFreeBadge />}
					<span>{formatTimestamp(row.timestamp)}</span>
				</span>
			}
		>
			<div className="spot-drawer-summary">
				<div>
					<div className="spot-eyebrow">
						{row.holdout
							? statsText("stats.ResultsFeed.WouldSaveLabel")
							: statsText("stats.Compounding.SavedLabel")}
					</div>
					<div className="spot-drawer-figure num">{formatSignedCompact(row.savedTokens)}</div>
				</div>
				<div>
					<div className="spot-eyebrow">{statsText("stats.Compounding.FetchedBack")}</div>
					<div className={recovered > 0 ? "spot-drawer-figure num tone-warn" : "spot-drawer-figure num"}>
						{formatCompact(recovered)}
					</div>
				</div>
				<div>
					<div className="spot-eyebrow">{statsText("stats.ResultsFeed.Net")}</div>
					{row.holdout ? (
						<div
							className="spot-drawer-figure dim"
							title={statsText("stats.ResultsFeed.HeldOutTheModelSawTheWholeresult")}
						>
							–
						</div>
					) : (
						<div
							className={
								row.netTokens < 0 ? "spot-drawer-figure num tone-bad" : "spot-drawer-figure num tone-ok"
							}
						>
							{formatSignedCompact(row.netTokens)}
						</div>
					)}
				</div>
			</div>

			<KeyValues
				items={[
					{
						key: "plain",
						label: statsText("stats.ResultsFeed.PlainWouldShow"),
						value: formatInteger(row.plainTokens),
					},
					{ key: "out", label: statsText("stats.ResultsFeed.TokensOut"), value: formatInteger(row.outTokens) },
					{ key: "in", label: statsText("stats.ResultsFeed.FullOutputRead"), value: formatInteger(row.inTokens) },
					{
						key: "hidden",
						label: row.holdout
							? statsText("stats.ResultsFeed.LinesItWouldHide")
							: statsText("stats.ResultsFeed.HiddenLines"),
						value: formatInteger(row.hiddenLines),
					},
					{
						key: "steps",
						label: statsText("stats.ResultsFeed.Steps"),
						value: row.steps.length > 0 ? row.steps.join(" → ") : "–",
					},
					{
						key: "cost",
						label: statsText("stats.ResultsFeed.SpotlightCost"),
						value: formatCost(row.spotlightUsd),
					},
					{ key: "ms", label: statsText("stats.ResultsFeed.ShapingTime"), value: formatDurationMs(row.shapeMs) },
				]}
			/>

			<div>
				<div className="section-label">{statsText("stats.ResultsFeed.Call")}</div>
				<pre className="code-block spot-drawer-call">{row.target}</pre>
			</div>

			<div>
				<div className="section-label">{statsText("stats.ResultsFeed.RecoveryTimeline")}</div>
				<ol className="spot-timeline">
					<li className="spot-timeline-item" data-kind={row.holdout ? "holdout" : "cut"}>
						<span className="spot-timeline-node" aria-hidden="true">
							<Scissors size={12} />
						</span>
						<div className="spot-timeline-body">
							<div className="row spot-timeline-head">
								<span className="cell-primary">
									{row.holdout
										? statsText("stats.ResultsFeed.HeldOutTheModelSawTheOriginal")
										: statsText("stats.ResultsFeed.Shortened")}
								</span>
								<span className="dim num">
									{row.holdout && statsText("stats.ResultsFeed.WouldBe")}
									{formatCompact(row.plainTokens)} → {formatCompact(row.outTokens)}{" "}
									{statsText("stats.Hero.TokensLabel")}
									{row.hiddenLines > 0 &&
										statsText("stats.ResultsFeed.LinesHidden", { v0: formatInteger(row.hiddenLines) })}
								</span>
							</div>
						</div>
					</li>
					{row.recoveries.map(r => (
						<li
							key={r.toolCallId}
							className="spot-timeline-item"
							data-kind={r.kind}
							style={{ "--kind": RECOVERY_KIND[r.kind].color }}
						>
							<span className="spot-timeline-node" aria-hidden="true">
								<CornerDownRight size={12} />
							</span>
							<div className="spot-timeline-body">
								<div className="row spot-timeline-head">
									<KindBadge kind={r.kind} />
									{r.turn && <Badge tone="warn">{statsText("stats.ResultsFeed.ExtraTurn")}</Badge>}
									<span className="spot-timeline-spacer" />
									<span className="num tone-warn">+{formatCompact(r.tokens)}</span>
								</div>
								<code className="spot-timeline-target" title={r.target}>
									<span className="dim">{r.tool} </span>
									{r.target}
								</code>
								<div className="micro">
									{r.after === 0
										? statsText("stats.ResultsFeed.TheNextCall")
										: statsText("stats.ResultsFeed.Later", {
												v0: formatInteger(r.after),
												v1:
													r.after === 1
														? statsText("stats.FetchBack.Call")
														: statsText("stats.Coverage.Calls"),
											})}
									{statsText("stats.ResultsFeed.AfterTheCut", {
										v0: formatElapsed(Math.max(0, r.timestamp - row.timestamp)),
									})}
								</div>
							</div>
						</li>
					))}
					<li className="spot-timeline-item" data-kind={statsText("stats.ResultsFeed.NetLabel")}>
						<span className="spot-timeline-node" aria-hidden="true" />
						<div className="spot-timeline-body">
							<div className="row spot-timeline-head">
								<span className="cell-primary">
									{row.holdout
										? row.recoveries.length === 0
											? statsText("stats.ResultsFeed.NothingFetchedBack")
											: statsText("stats.ResultsFeed.FetchedMoreAlthoughItSawEverything")
										: row.recoveries.length === 0
											? statsText("stats.ResultsFeed.NothingFetchedBackTheFullSavingStands")
											: statsText("stats.ResultsFeed.Net")}
								</span>
								<span className="spot-timeline-spacer" />
								{row.holdout ? (
									<span className="dim">{statsText("stats.ResultsFeed.SavesNothing")}</span>
								) : (
									<NetCell value={row.netTokens} />
								)}
							</div>
						</div>
					</li>
				</ol>
			</div>
		</Drawer>
	);
}
