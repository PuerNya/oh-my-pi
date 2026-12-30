import { statsText } from "../i18n";
/**
 * Headline tiles for one trace: wall time split into model/tool/idle, then
 * turns, requests, tool calls, agents, tokens, cost.
 */

import { formatCompact, formatElapsed, formatEstimatedCost, formatInteger, formatPercent } from "../data/formatters";
import type { TraceSummary } from "../types";
import { Stat, StatGrid } from "../ui";

export interface SummaryStripProps {
	summary: TraceSummary;
}

export function SummaryStrip({ summary }: SummaryStripProps) {
	const share = (ms: number) =>
		summary.wallMs > 0
			? statsText("stats.SummaryStrip.OfWall", { v0: formatPercent(ms / summary.wallMs) })
			: undefined;
	return (
		<StatGrid min={112}>
			<Stat size="sm" label={statsText("stats.SummaryStrip.WallTime")} value={formatElapsed(summary.wallMs)} />
			<Stat
				size="sm"
				label={statsText("stats.SummaryStrip.ModelTime")}
				value={formatElapsed(summary.modelMs)}
				hint={share(summary.modelMs)}
			/>
			<Stat
				size="sm"
				label={statsText("stats.SummaryStrip.ToolTime")}
				value={formatElapsed(summary.toolMs)}
				hint={share(summary.toolMs)}
			/>
			<Stat
				size="sm"
				label={statsText("stats.SummaryStrip.Idle")}
				value={formatElapsed(summary.idleMs)}
				hint={share(summary.idleMs)}
			/>
			<Stat size="sm" label={statsText("stats.SummaryStrip.Turns")} value={formatInteger(summary.turns)} />
			<Stat
				size="sm"
				label={statsText("stats.nav.Requests")}
				value={formatInteger(summary.requests)}
				hint={statsText("stats.SummaryStrip.ToolCalls", { v0: formatInteger(summary.toolCalls) })}
			/>
			<Stat size="sm" label={statsText("stats.Traces.Agents")} value={formatInteger(summary.subagents)} />
			<Stat size="sm" label={statsText("stats.Errors.Tokens")} value={formatCompact(summary.totalTokens)} />
			<Stat
				size="sm"
				label={statsText("stats.Models.Cost")}
				value={formatEstimatedCost(summary.costTotal, summary.unpricedRequests)}
			/>
		</StatGrid>
	);
}
