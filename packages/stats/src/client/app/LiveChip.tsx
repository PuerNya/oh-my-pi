import { statsText } from "../i18n";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { formatInteger } from "../data/formatters";
import { useLiveStatus } from "../data/live";
import { Dot } from "../ui";

/** Topbar ingest status; click to sync now. */
export function LiveChip() {
	const { sync, indexingHours, connected, requestSync } = useLiveStatus();
	const now = useNow(sync.phase === "idle" ? 15_000 : null);

	let body: ReactNode;
	let title: string;
	if (!connected) {
		body = (
			<>
				<Dot tone="warn" />
				<span>{statsText("stats.LiveChip.Reconnecting")}</span>
			</>
		);
		title = statsText("stats.LiveChip.LostTheLiveConnectionToTheStats");
	} else if (sync.phase === "syncing") {
		body = (
			<>
				<RefreshCw size={13} className="spin" />
				<span>{statsText("stats.LiveChip.Syncing")}</span>
				{sync.total > 0 && (
					<span className="live-chip-count">
						{formatInteger(sync.current)}/{formatInteger(sync.total)}
					</span>
				)}
			</>
		);
		title = statsText("stats.LiveChip.IngestingSessionFiles");
	} else if (sync.phase === "error") {
		body = (
			<>
				<Dot tone="bad" />
				<span>{statsText("stats.LiveChip.SyncFailed")}</span>
			</>
		);
		title = statsText("stats.LiveChip.ClickToRetry", { v0: sync.error ?? statsText("stats.LiveChip.SyncFailed") });
	} else if (indexingHours > INDEXING_VISIBLE_HOURS) {
		body = (
			<>
				<RefreshCw size={13} className="spin" />
				<span>{statsText("stats.LiveChip.Indexing")}</span>
				<span className="live-chip-count">
					{formatInteger(indexingHours)}
					{statsText("stats.LiveChip.HLeft")}
				</span>
			</>
		);
		title = statsText("stats.LiveChip.BuildingHourlyRollupsOlderRangesFillIn");
	} else {
		body = (
			<>
				<Dot tone="live" pulse />
				<span>{statsText("stats.LiveChip.Live")}</span>
				{sync.lastSyncedAt !== null && <span className="live-chip-count">{ago(now - sync.lastSyncedAt)}</span>}
			</>
		);
		title = statsText("stats.LiveChip.ClickToSyncSessionFilesNow");
	}

	return (
		<button
			type="button"
			className="live-chip"
			onClick={requestSync}
			disabled={sync.phase === "syncing"}
			title={title}
		>
			{body}
		</button>
	);
}

/** A handful of dirty hours is normal live churn; only a real backlog is worth showing. */
const INDEXING_VISIBLE_HOURS = 24;

function useNow(intervalMs: number | null): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (intervalMs === null) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs]);
	return now;
}

function ago(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 45) return statsText("stats.LiveChip.JustNow");
	const m = Math.round(s / 60);
	if (m < 60) return statsText("stats.LiveChip.MAgo", { v0: m });
	const h = Math.round(m / 60);
	return h < 24
		? statsText("stats.LiveChip.HAgo", { v0: h })
		: statsText("stats.LiveChip.DAgo", { v0: Math.round(h / 24) });
}
