import { statsText } from "../i18n";
import { Legend } from "../charts";
import { formatElapsed, formatInteger } from "../data/formatters";
import type { SpotlightDashboardStats } from "../types";
import { Card } from "../ui";
import { formatShare } from "./meta";

const LEGEND = [
	{ key: "fetch", label: statsText("stats.TimeCost.FetchBackTurns"), color: "var(--spot-turns)" },
	{ key: "shape", label: statsText("stats.TimeCost.Shaping"), color: "var(--spot-cost)" },
];

/** Share of the experiment's agent time spent on requests that only fetched cut output back, and on shaping. */
export function TimeCost({ stats, stale }: { stats: SpotlightDashboardStats; stale: boolean }) {
	const row = stats.timeCost;
	const fetchShare = row.agentMs > 0 ? row.fetchBackMs / row.agentMs : 0;
	const shapeShare = row.agentMs > 0 ? row.shapeMs / row.agentMs : 0;
	// Shares are a few percent: scale the bars to the total (with headroom) so they stay readable.
	const top = fetchShare + shapeShare;
	const scale = top > 0 ? top * 1.15 : 1;
	const fetchWidth = (fetchShare / scale) * 100;
	const shapeWidth = (shapeShare / scale) * 100;

	return (
		<Card
			index={3}
			title={statsText("stats.TimeCost.TimeCost")}
			description={statsText("stats.TimeCost.ShareOfTheExperimentSessionsModelTime")}
			actions={<Legend items={LEGEND} />}
			stale={stale}
			footer={statsText("stats.TimeCost.ModelTimeIsTheSummedDurationOf", { v0: formatShare(scale) })}
		>
			{row.agentMs === 0 ? (
				<div className="empty">{statsText("stats.TimeCost.NoExperimentRequestsInThisRange")}</div>
			) : (
				<ul className="spot-time">
					<li className="spot-time-row">
						<span className="spot-time-label">{statsText("stats.ShareTrend.ShapedSessions")}</span>
						<span className="spot-time-track" aria-hidden="true">
							<span
								className="spot-time-fill"
								style={{ width: `${fetchWidth}%`, background: "var(--spot-turns)" }}
							/>
							<span
								className="spot-time-fill"
								style={{ width: `${shapeWidth}%`, background: "var(--spot-cost)" }}
							/>
						</span>
						<span className="spot-time-share num">{formatShare(top)}</span>
						<span className="spot-time-detail">
							<span className="num">{formatElapsed(row.fetchBackMs)}</span> {statsText("stats.TimeCost.In")}{" "}
							<span className="num">{formatInteger(row.fetchBackTurns)}</span>{" "}
							{row.fetchBackTurns === 1 ? statsText("stats.TimeCost.Turn") : statsText("stats.TimeCost.Turns")} ·{" "}
							<span className="num">{formatElapsed(row.shapeMs)}</span>{" "}
							{statsText("stats.TimeCost.ShapingLabel")}
							<span className="dim">
								{" "}
								{statsText("stats.Hero.Of")} <span className="num">{formatElapsed(row.agentMs)}</span>
							</span>
						</span>
					</li>
				</ul>
			)}
		</Card>
	);
}
