import type { StatsJudgeProvider } from "@oh-my-pi/omp-stats";
import { openTernPage } from "../../tools/browser/tern/user-page";
import * as openUtils from "../../utils/open";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { englishMessages } from "@oh-my-pi/pi-utils/locale";
import resultCopy from "./stats-dashboard.messages.json" with { type: "json" };

const tr = defineMessages(resultCopy);
const english = englishMessages(resultCopy);

export const DEFAULT_STATS_DASHBOARD_PORT = 3847;

interface StatsDashboardServer {
	hostname: string;
	port: number;
	stop: () => void;
}

export interface StatsDashboardArgs {
	port: number;
	host: string;
}

export interface StatsDashboardLaunchResult {
	url: string;
	message: string;
}

let activeStatsServer: StatsDashboardServer | undefined;

function parsePort(value: string | undefined, say: typeof tr): number | string {
	if (!value) return say("slashResult.stats.missingPort", { usage: say("slashResult.stats.usage") });
	if (!/^\d+$/.test(value)) return say("slashResult.stats.invalidPort", { value });
	const port = Number(value);
	if (!Number.isInteger(port) || port < 0 || port > 65_535) return say("slashResult.stats.invalidPort", { value });
	return port;
}

export function parseStatsDashboardArgs(args: string, tui = false): StatsDashboardArgs | { error: string } {
	const say = tui ? tr : english;
	const tokens = args.split(/\s+/).filter(Boolean);
	let port = DEFAULT_STATS_DASHBOARD_PORT;
	let host = "127.0.0.1";

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token === "--port" || token === "-p") {
			const parsed = parsePort(tokens[++i], say);
			if (typeof parsed === "string") return { error: parsed };
			port = parsed;
			continue;
		}
		if (token.startsWith("--port=")) {
			const parsed = parsePort(token.slice("--port=".length), say);
			if (typeof parsed === "string") return { error: parsed };
			port = parsed;
			continue;
		}
		if (token === "--host") {
			const value = tokens[++i];
			if (!value) return { error: say("slashResult.stats.missingHost", { usage: say("slashResult.stats.usage") }) };
			host = value;
			continue;
		}
		if (token.startsWith("--host=")) {
			const value = token.slice("--host=".length);
			if (!value) return { error: say("slashResult.stats.missingHost", { usage: say("slashResult.stats.usage") }) };
			host = value;
			continue;
		}
		return { error: say("slashResult.stats.unknown", { token, usage: say("slashResult.stats.usage") }) };
	}

	return { port, host };
}

/**
 * Start (or reuse) the dashboard and open it (in a Tern pane, in a browser
 * block beside omp's; elsewhere in the system browser), without waiting for
 * ingest: the server syncs sessions in the background and streams progress to the page.
 * `judge` powers the Frustration page's judge runs; a later launch replaces
 * the registered one, so the dashboard always judges through the most recent
 * session.
 */
export async function launchStatsDashboard(
	args: StatsDashboardArgs,
	judge?: StatsJudgeProvider,
	tui = false,
): Promise<StatsDashboardLaunchResult> {
	const say = tui ? tr : english;
	// Intentional latency boundary: keeps the stats server, aggregator, and DB out of CLI/TUI startup.
	const stats = await import("@oh-my-pi/omp-stats");
	let requestedAddressIgnored = false;

	if (!activeStatsServer) {
		activeStatsServer = await stats.startServer(args.port, args.host, { judge });
	} else {
		requestedAddressIgnored = args.port !== activeStatsServer.port || args.host !== activeStatsServer.hostname;
		// Resolves to the live in-process server; only re-registers the judge.
		if (judge) await stats.startServer(activeStatsServer.port, activeStatsServer.hostname, { judge });
	}

	const url = stats.formatStatsDashboardUrl(activeStatsServer.hostname, activeStatsServer.port);
	const page = await openTernPage(url, "beside");
	if (page) page.disconnect();
	else openUtils.openPath(url);

	const serverLine = requestedAddressIgnored
		? say("slashResult.stats.ignored", { url, host: args.host, port: args.port })
		: say("slashResult.stats.available", { url });

	return { url, message: say("slashResult.stats.sync", { serverLine }) };
}
