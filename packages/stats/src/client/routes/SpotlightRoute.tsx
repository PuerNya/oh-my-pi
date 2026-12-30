import { statsText } from "../i18n";
import { ScanSearch } from "lucide-react";
import { useState } from "react";
import { getSpotlightDashboardStats } from "../api";
import { useQuery } from "../data/query";
import { rangeMeta } from "../data/range";
import { Compounding } from "../spotlight/Compounding";
import { Coverage } from "../spotlight/Coverage";
import { Economics } from "../spotlight/Economics";
import { FetchBack, FetchBackGaps } from "../spotlight/FetchBack";
import { SpotlightHero } from "../spotlight/Hero";
import { Overhead } from "../spotlight/Overhead";
import { Ranking } from "../spotlight/Ranking";
import { ResultsFeed } from "../spotlight/ResultsFeed";
import { SavingsOverTime, WhereSavingsWent } from "../spotlight/Savings";
import { ShareTrend } from "../spotlight/ShareTrend";
import { Steps } from "../spotlight/Steps";
import { TimeCost } from "../spotlight/TimeCost";
import type { SpotlightAgentScope, TimeRange } from "../types";
import { Card, ChartSkeleton, PageHeader, QueryView, Segmented } from "../ui";
import "../spotlight/spotlight.css";

export interface SpotlightRouteProps {
	active: boolean;
	range: TimeRange;
}

const AGENT_OPTIONS = [
	{
		value: "all",
		label: statsText("stats.range.All"),
		title: statsText("stats.Spotlight.EveryExperimentSessionSubagentsAndAdvisorsIncluded"),
	},
	{
		value: "main",
		label: statsText("stats.Spotlight.Main"),
		title: statsText("stats.Spotlight.SessionsYouDroveTheMainAgentOnly"),
	},
	{
		value: "subagent",
		label: statsText("stats.Overview.Subagents"),
		title: statsText("stats.Spotlight.SessionsTheTaskToolSpawned"),
	},
] as const;

/** Prose for the scope in empty states ("main-agent "). */
const AGENT_SCOPE_PROSE: Record<SpotlightAgentScope, string> = {
	all: "",
	main: statsText("stats.Spotlight.MainAgent"),
	subagent: statsText("stats.Spotlight.Subagent"),
};

/** The page reads as four questions, in order; each heading opens the cards that answer one. */
function SectionHeading({ id, title, children }: { id: string; title: string; children: string }) {
	return (
		<header className="spot-section rise" id={id}>
			<h2 className="spot-section-title">{title}</h2>
			<p className="spot-section-copy">{children}</p>
		</header>
	);
}

export function SpotlightRoute({ active, range }: SpotlightRouteProps) {
	// Every experiment session shapes, subagents included; scoping keeps their very different workloads apart.
	const [agent, setAgent] = useState<SpotlightAgentScope>("all");
	const stats = useQuery(
		["spotlight", range, agent],
		({ signal }) => getSpotlightDashboardStats(range, agent, signal),
		{ enabled: active },
	);
	const meta = rangeMeta(range);
	const experimentStart = stats.data?.experimentStart ?? null;

	return (
		<div className="page spot-page">
			<PageHeader
				title="Spotlight"
				description={statsText("stats.Spotlight.WhatShapingToolOutputSavedInAgainst", { v0: meta.windowLabel })}
				actions={
					<Segmented
						aria-label={statsText("stats.Spotlight.Sessions")}
						options={AGENT_OPTIONS}
						value={agent}
						onChange={setAgent}
					/>
				}
			/>

			<QueryView
				query={stats}
				skeleton={<ChartSkeleton height={220} />}
				isEmpty={data => data.sessions === 0 && data.recent.length === 0}
				empty={
					<Card>
						<div className="spot-empty">
							<span className="spot-empty-icon" aria-hidden="true">
								<ScanSearch size={20} />
							</span>
							<h2 className="spot-empty-title">
								{experimentStart === null
									? statsText("stats.Spotlight.TheSpotlightExperimentHasnTRunYet")
									: statsText("stats.Spotlight.NoExperimentSessionsIn", {
											v0: AGENT_SCOPE_PROSE[agent],
											v1: meta.windowLabel,
										})}
							</h2>
							<p className="spot-empty-hint">
								{experimentStart === null ? (
									<>
										{statsText("stats.Spotlight.TurnItOnWith")} <code>spotlight.experiment.enabled</code>{" "}
										{statsText("stats.Spotlight.InYourSettingsOr")} <code>PI_SPOTLIGHT_EXPERIMENT=1</code>
										{statsText("stats.Spotlight.EverySessionThenShapesToolOutputA")}
									</>
								) : agent === "all" ? (
									statsText("stats.Spotlight.TryALongerRangeOrStartA")
								) : (
									statsText("stats.Spotlight.TryALongerRangeOrSwitchTo")
								)}
							</p>
						</div>
					</Card>
				}
			>
				{data => (
					<>
						<SpotlightHero stats={data} windowLabel={meta.windowLabel} stale={stats.stale} />

						<SectionHeading id="spot-saved" title={statsText("stats.Spotlight.WhatItSaved")}>
							{statsText("stats.Spotlight.WhereTheSavingCameFromWhatFetch")}
						</SectionHeading>
						<div className="grid grid-main-side">
							<SavingsOverTime stats={data} range={range} stale={stats.stale} />
							<WhereSavingsWent stats={data} stale={stats.stale} />
						</div>
						<Compounding stats={data} active={active} stale={stats.stale} />
						<ShareTrend stats={data} range={range} stale={stats.stale} />

						<SectionHeading id="spot-cost" title={statsText("stats.Spotlight.WhatItCost")}>
							{statsText("stats.Spotlight.AgentTimeSpotlightSLatencyAndFailures")}
						</SectionHeading>
						<TimeCost stats={data} stale={stats.stale} />
						<Overhead stats={data} stale={stats.stale} />

						<SectionHeading id="spot-work" title={statsText("stats.Spotlight.IsSpotlightDoingTheWork")}>
							{statsText("stats.Spotlight.WhetherItsHeatFindsTheLinesThe")}
						</SectionHeading>
						<Ranking stats={data} stale={stats.stale} />
						<FetchBack stats={data} stale={stats.stale} />
						<FetchBackGaps stats={data} stale={stats.stale} />

						<SectionHeading id="spot-tune" title={statsText("stats.Spotlight.WhereToTune")}>
							{statsText("stats.Spotlight.WhichStepsSizesAndToolsPayAnd")}
						</SectionHeading>
						<Steps stats={data} stale={stats.stale} />
						<Economics stats={data} stale={stats.stale} />
						<Coverage stats={data} stale={stats.stale} />
						<ResultsFeed rows={data.recent} stale={stats.stale} />
					</>
				)}
			</QueryView>
		</div>
	);
}
