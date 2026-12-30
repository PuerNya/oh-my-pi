import { statsText } from "../i18n";
import { TriangleAlert } from "lucide-react";
import { formatCompact, formatInteger } from "../data/formatters";
import type { SpotlightDashboardStats } from "../types";
import { Stat } from "../ui";
import { foldTools, formatInterval, formatShare, formatSignedCompact, formatSignedCost, OTHER_TOOLS } from "./meta";

export interface SpotlightHeroProps {
	stats: SpotlightDashboardStats;
	/** Prose window ("the last 7 days"). */
	windowLabel: string;
	stale: boolean;
}

/**
 * Headline: the holdout-adjusted net (tokens and $, with intervals) against what `plain` would have shown, the old
 * full-output figure struck through as the baseline note, then gross, the excess fetch-back and the sample.
 */
export function SpotlightHero({ stats, windowLabel, stale }: SpotlightHeroProps) {
	const { gross, clawback, adjusted } = stats;
	const net = adjusted.netTokens;
	const netUsd = adjusted.netUsd;
	const tokenInterval = formatInterval(net, formatSignedCompact);
	const usdInterval = formatInterval(netUsd, formatSignedCost);
	// A tool's baseline only matters when it has cuts to adjust; `adjusted.byTool` runs the largest saving first.
	const thin = adjusted.byTool.filter(row => row.cuts > 0 && row.holdouts < adjusted.minHoldouts).map(row => row.tool);
	// Prose list: `read`, `read and bash`, `read, bash and eval`, `read, bash, … and 4 more tools`.
	const thinFold = foldTools(thin);
	const thinNames =
		thinFold.rest.length > 0
			? [...thinFold.listed, statsText("stats.Hero.MoreTools", { v0: thinFold.rest.length })]
			: thin;
	const thinProse =
		thinNames.length < 2
			? (thinNames[0] ?? "")
			: statsText("stats.Hero.And", { v0: thinNames.slice(0, -1).join(", "), v1: thinNames.at(-1) ?? "" });
	const heldFold = foldTools(adjusted.byTool);
	const heldRows = heldFold.listed.map(row => ({
		tool: row.tool,
		holdouts: row.holdouts,
		thin: thin.includes(row.tool),
	}));
	if (heldFold.rest.length > 0) {
		heldRows.push({
			tool: OTHER_TOOLS,
			holdouts: heldFold.rest.reduce((sum, row) => sum + row.holdouts, 0),
			thin: heldFold.rest.some(row => thin.includes(row.tool)),
		});
	}
	const overstated = gross.fullSavedTokens > 0 ? 1 - gross.savedTokens / gross.fullSavedTokens : null;

	return (
		<section
			className="card rise spot-hero"
			data-stale={stale}
			aria-label={statsText("stats.Hero.SpotlightSavingsSummary")}
		>
			<div className="spot-hero-main">
				<div className="spot-hero-headline">
					<div className="spot-eyebrow">
						{statsText("stats.Hero.NetSavedIn")} {windowLabel}
						{statsText("stats.Hero.AfterFetchBacksACutCaused")}
					</div>
					<div className="spot-hero-figures">
						<span
							className="spot-hero-value gradient-text"
							title={
								net.value === null
									? undefined
									: statsText("stats.Hero.Tokens", { v0: formatInteger(net.value) })
							}
						>
							{net.value === null ? "–" : formatSignedCompact(net.value)}
						</span>
						<span className="spot-hero-unit">{statsText("stats.Hero.TokensLabel")}</span>
						{netUsd.value !== null && (
							<span
								className="spot-hero-usd"
								data-negative={netUsd.value < 0}
								title={statsText("stats.Hero.AvoidedContextPricedAtEachLaterRequest")}
							>
								{formatSignedCost(netUsd.value)}
							</span>
						)}
					</div>
					{(tokenInterval !== "" || usdInterval !== "") && (
						<div className="spot-hero-interval">
							{statsText("stats.Hero.90Interval")}{" "}
							<span className="num">{[tokenInterval, usdInterval].filter(Boolean).join(" · ")}</span>
						</div>
					)}
				</div>
				<div className="spot-hero-aside">
					<p className="spot-hero-note">
						{statsText("stats.Hero.CountedAgainstWhatPiWouldHaveShown")}
						<code>{statsText("stats.Hero.Plain")}</code>
						{statsText("stats.Hero.ForTheSameCallItsInlineCap")}{" "}
						{gross.fullSavedTokens > gross.savedTokens && (
							<>
								{statsText("stats.Hero.AgainstTheFullOutputTheShapingRead")}{" "}
								<s className="spot-struck num">{formatCompact(gross.fullSavedTokens)}</s>
								{statsText("stats.Hero.OverstatingTheGrossBy")} {formatShare(overstated)}.{" "}
							</>
						)}
						{gross.widerThanPlain > 0 &&
							statsText("stats.Hero.WiderThanPlainWouldHaveShownCuts", {
								v0: formatInteger(gross.widerThanPlain),
								v1:
									gross.widerThanPlain === 1
										? statsText("stats.Hero.ResultWas")
										: statsText("stats.Hero.ResultsWere"),
							})}
						{gross.estimatedPlain > 0 &&
							statsText("stats.Hero.OlderPlainFromTheInlineCap", {
								v0: formatInteger(gross.estimatedPlain),
								v1:
									gross.estimatedPlain === 1
										? statsText("stats.Hero.ResultEstimates")
										: statsText("stats.Hero.ResultsEstimate"),
							})}
					</p>
					{thin.length > 0 && (
						<p className="spot-hero-warn" role="note">
							<TriangleAlert size={14} aria-hidden="true" />
							<span>
								{thinProse} {thin.length === 1 ? statsText("stats.Hero.Has") : statsText("stats.Hero.Have")}{" "}
								{statsText("stats.Hero.FewerThan")} {formatInteger(adjusted.minHoldouts)}{" "}
								{statsText("stats.Hero.HeldOutResults")}{" "}
								{thin.length === 1 ? statsText("stats.Hero.Its") : statsText("stats.Hero.Their")}{" "}
								{statsText("stats.Hero.PartOfTheNetRestsOnA")}
							</span>
						</p>
					)}
				</div>
			</div>

			<div className="spot-hero-stats">
				<Stat
					size="sm"
					label={statsText("stats.Hero.GrossVsPlain")}
					title={statsText("stats.Hero.PlainShortenedTokensOverShortenedResultsA")}
					value={formatSignedCompact(gross.savedTokens)}
					hint={statsText("stats.Hero.OfToolOutputOfResultsShortened", {
						v0: formatShare(gross.ofToolOutput),
						v1: formatInteger(gross.shaped),
						v2: formatInteger(gross.results),
					})}
				/>
				<Stat
					size="sm"
					label={statsText("stats.Hero.FetchedBackBeyondBaseline")}
					title={statsText("stats.Hero.FetchBackTokensBeyondWhatHeldOut")}
					value={adjusted.excessTokens.value === null ? "–" : formatSignedCompact(-adjusted.excessTokens.value)}
					hint={
						<>
							{statsText("stats.Hero.Of")} {formatCompact(clawback.tokens)} {statsText("stats.Hero.FetchedBack")}
							{adjusted.excessTokens.lo !== null && adjusted.excessTokens.hi !== null && (
								<>
									{" "}
									<span className="dim">
										·{" "}
										<span className="spot-nowrap">
											90% {formatInterval(adjusted.excessTokens, formatCompact)}
										</span>
									</span>
								</>
							)}
						</>
					}
				/>
				<Stat
					size="sm"
					label={statsText("stats.Hero.HeldOut")}
					title={statsText("stats.Hero.WouldBeCutsShownWholeAtRandom", { v0: adjusted.minHoldouts })}
					value={formatInteger(stats.holdouts)}
					hint={
						<span className="spot-hero-tools">
							{heldRows.map(row => (
								<span
									key={row.tool}
									data-thin={row.thin}
									title={
										row.tool === OTHER_TOOLS
											? heldFold.rest.map(rest => `${rest.tool} ${formatInteger(rest.holdouts)}`).join(", ")
											: row.thin
												? statsText("stats.Hero.UnderHeldOut", { v0: row.tool, v1: adjusted.minHoldouts })
												: undefined
									}
								>
									{row.tool} <span className="num">{formatInteger(row.holdouts)}</span>
									{row.thin && <TriangleAlert size={11} aria-label={statsText("stats.Hero.ThinBaseline")} />}
								</span>
							))}
						</span>
					}
				/>
				<Stat
					size="sm"
					label={statsText("stats.Hero.ScoreFreeCuts")}
					title={statsText("stats.Hero.CutsARandomCoinMadeWithoutSpotlight")}
					value={formatInteger(stats.scoreFree)}
					hint={statsText("stats.Hero.CutWithoutSpotlightForComparison")}
				/>
				<Stat
					size="sm"
					label={statsText("stats.Spotlight.Sessions")}
					value={formatInteger(stats.sessions)}
					hint={statsText("stats.Hero.ExperimentSessionsAllShaped")}
				/>
			</div>
		</section>
	);
}
