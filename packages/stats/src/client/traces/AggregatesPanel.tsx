import { statsText } from "../i18n";
/**
 * Per-tool duration aggregates for one trace (sortable; server order is total
 * time descending).
 */

import { formatDurationMs, formatInteger } from "../data/formatters";
import type { TraceToolStat } from "../types";
import { Badge, Card, type Column, MeterCell, Table } from "../ui";

export interface AggregatesPanelProps {
	toolStats: TraceToolStat[];
	index?: number;
}

export function AggregatesPanel({ toolStats, index }: AggregatesPanelProps) {
	if (toolStats.length === 0) return null;
	const maxTotal = Math.max(...toolStats.map(stat => stat.totalMs));
	const columns: Column<TraceToolStat>[] = [
		{
			key: "tool",
			header: statsText("stats.Tools.Tool"),
			render: row => <span className="mono">{row.tool}</span>,
			sort: row => row.tool,
		},
		{
			key: "calls",
			header: statsText("stats.Tools.Calls"),
			align: "right",
			render: row => <span className="num">{formatInteger(row.calls)}</span>,
			sort: row => row.calls,
		},
		{
			key: "errors",
			header: statsText("stats.nav.Errors"),
			align: "right",
			render: row =>
				row.errors > 0 ? (
					<Badge tone="bad">
						{formatInteger(row.errors)} {statsText("stats.Frustration.Failed")}
					</Badge>
				) : (
					<span className="num dim">0</span>
				),
			sort: row => row.errors,
		},
		{
			key: "total",
			header: statsText("stats.Chart.Total"),
			align: "right",
			width: 200,
			render: row => (
				<MeterCell value={row.totalMs} max={maxTotal} display={formatDurationMs(row.totalMs)} color="var(--warn)" />
			),
			sort: row => row.totalMs,
		},
		{
			key: "avg",
			header: statsText("stats.AggregatesPanel.Avg"),
			align: "right",
			render: row => <span className="num">{formatDurationMs(row.calls > 0 ? row.totalMs / row.calls : 0)}</span>,
			sort: row => (row.calls > 0 ? row.totalMs / row.calls : 0),
		},
		{
			key: "max",
			header: statsText("stats.AggregatesPanel.Max"),
			align: "right",
			render: row => <span className="num">{formatDurationMs(row.maxMs)}</span>,
			sort: row => row.maxMs,
		},
	];
	return (
		<Card
			title={statsText("stats.AggregatesPanel.ToolAggregates")}
			description={statsText("stats.AggregatesPanel.ToolsByTotalTime", { v0: toolStats.length })}
			flush
			index={index}
		>
			<Table columns={columns} rows={toolStats} rowKey={row => row.tool} dense limit={12} />
		</Card>
	);
}
