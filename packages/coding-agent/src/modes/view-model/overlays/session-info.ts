import { getEnvApiKey, getProviderDetails, type ProviderDetails } from "@oh-my-pi/pi-ai";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { bold } from "@oh-my-pi/pi-tui/theme/theme";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { defineMessages, translate, uiLocale } from "@oh-my-pi/pi-utils/i18n";
import type { AgentSession } from "../../../session/agent-session";
import { formatAiuCredits } from "../../../session/aiu-billing";
import {
	currentRuntimeIdentity,
	formatRuntimeIdentity,
	runtimeIdentityHistory,
	sameRuntimeIdentity,
} from "../../../session/runtime-identity";
import { captureSessionModes } from "../../../slash-commands/helpers/session-modes";
import { replaceTabs } from "../../../utils/text-width";
import messages from "../../controllers/command-controller.messages.json" with { type: "json" };
import type { InteractiveModeContext } from "../../types";
import { promptCacheDetails } from "../status-line/prompt-cache";
import type { ContextUsage } from "../status-line/types";

const t = defineMessages(messages);
const MAX_LISTED_BUILDS = 5;

type Tone = "dim" | "warning" | "success" | "error";
interface Part {
	readonly t: string;
	readonly s?: Tone;
}

interface SessionField {
	readonly label: string;
	readonly value: readonly Part[];
	readonly total?: boolean;
}

export type SessionRow = SessionField | { readonly label?: never; readonly value: readonly Part[] };

export interface SessionStatsGroup {
	readonly kind: "messages" | "tokens" | "cost";
	readonly head: string;
	readonly rows: readonly SessionField[];
}

export type SessionSection =
	| SessionStatsGroup
	| { readonly kind: "builds"; readonly head?: never; readonly rows: readonly SessionField[] }
	| {
			readonly kind: "modes" | "provider" | "cache" | "lsp" | "mcp";
			readonly head: string;
			readonly rows: readonly SessionRow[];
	  };

/** A snapshot of the focused session. Only the presentation reads the live language scope. */
export interface SessionReport {
	readonly id: string;
	readonly file: string | undefined;
	readonly local: string;
	readonly context?: ContextUsage;
	sections(native: boolean): readonly SessionSection[];
}

export function sessionFieldLabel(field: "id" | "file" | "local", native: boolean): string {
	const key = `status.command.${field}` as const;
	const label = { id: "ID", file: "File", local: "Local" }[field];
	return native ? translate(key, label, messages[key][1]) : t(key);
}

function clean(value: string): string {
	return replaceTabs(sanitizeText(value));
}

function row(label: string, text: string, tone?: Tone): SessionField {
	return { label, value: [{ t: clean(text), s: tone }] };
}

function note(text: string): SessionRow {
	return { value: [{ t: text, s: "dim" }] };
}

function providerSnapshot(session: AgentSession, sessionId: string): ProviderDetails | undefined {
	const model = session.model;
	if (!model) return undefined;
	const { authStorage } = session.modelRegistry;
	const { provider } = model;
	const authMode = authStorage.credentials.hasOAuth(provider)
		? "oauth"
		: authStorage.credentials.has(provider)
			? "api key"
			: getEnvApiKey(provider)
				? "env api key"
				: authStorage.keys.source(provider) !== undefined
					? "runtime/fallback"
					: "unknown";
	return getProviderDetails({
		model,
		sessionId,
		authMode,
		credentialSource: authStorage.keys.describe(provider, sessionId),
		preferWebsockets: session.preferWebsockets,
		providerSessionState: session.providerSessionState,
	});
}

// ProviderDetails is the unlocalized pi-ai schema. Translate only known metadata, never model IDs or credential descriptions.
const providerFields: Readonly<
	Record<string, { label?: keyof typeof messages; values?: Readonly<Record<string, keyof typeof messages>> }>
> = {
	Model: { label: "status.command.modelName" },
	Endpoint: { label: "status.command.endpoint" },
	Source: { label: "status.command.source" },
	Auth: {
		label: "status.command.auth",
		values: {
			"api key": "security.status.api",
			"env api key": "security.status.env",
			"runtime/fallback": "security.status.runtime",
			auto: "status.command.autoAuth",
			unknown: "status.command.unknownState",
		},
	},
	Transport: {
		label: "status.command.transport",
		values: {
			"sse (fallback)": "status.command.fallback",
			"websocket preferred": "status.command.preferred",
		},
	},
	WebSocket: {
		values: {
			off: "status.command.off",
			"disabled after fallback": "status.command.disabledFallback",
			connected: "status.command.connected",
			prewarmed: "status.command.prewarmed",
			enabled: "status.command.enabled",
			"waiting for first request": "status.command.first",
		},
	},
	Reuse: {
		label: "status.command.reuse",
		values: {
			"no session key": "status.command.noKey",
			"append enabled": "status.command.append",
			"full request": "status.command.full",
		},
	},
};

function providerRows(details: ProviderDetails, native: boolean): SessionRow[] {
	const rows = [
		row(
			native
				? translate("status.command.name", "Name", messages["status.command.name"][1])
				: t("status.command.name"),
			details.provider,
		),
	];
	for (const { label, value } of details.fields) {
		const field = Object.hasOwn(providerFields, label) ? providerFields[label] : undefined;
		const key = field?.values && Object.hasOwn(field.values, value) ? field.values[value] : undefined;
		const name = field?.label ? t(field.label) : label;
		rows.push(row(native ? name : `${name}:`, key ? t(key) : value));
	}
	return rows;
}

function formatRows(rows: readonly SessionRow[], theme: Pick<Theme, "fg">): string {
	let text = "";
	for (const entry of rows) {
		if (entry.label !== undefined) text += `${theme.fg("dim", entry.label)} `;
		for (const part of entry.value) text += part.s ? theme.fg(part.s, part.t) : part.t;
		text += "\n";
	}
	return text;
}

export function renderProviderSection(details: ProviderDetails, theme: Pick<Theme, "fg">): string {
	return formatRows(providerRows(details, false), theme);
}

export function renderSessionReport(report: SessionReport, theme: Pick<Theme, "fg">): string {
	let text = "";
	for (const field of ["file", "id", "local"] as const) {
		text += `${theme.fg("dim", sessionFieldLabel(field, false))} ${clean(report[field] ?? t("status.command.inMemory"))}\n`;
	}
	for (const section of report.sections(false)) {
		if (section.head !== undefined) text += `\n${bold(section.head)}\n`;
		text += formatRows(section.rows, theme);
	}
	return text;
}

/** Read session, provider and server state once; a language change must not re-query a different session. */
export function captureSessionReport(
	session: AgentSession,
	host: Pick<InteractiveModeContext, "lspServers" | "mcpManager">,
): SessionReport {
	const stats = session.getSessionStats();
	const premium =
		typeof stats.premiumRequests === "number"
			? stats.premiumRequests
			: session.sessionManager.getUsageStatistics().premiumRequests;
	const requests = Math.round((premium + Number.EPSILON) * 100) / 100;
	const modes = captureSessionModes(session);
	const builds = runtimeIdentityHistory(session.sessionManager.getEntries());
	const running = currentRuntimeIdentity();
	const hidden = builds.length > MAX_LISTED_BUILDS ? builds.length - MAX_LISTED_BUILDS + 1 : 0;
	const provider = providerSnapshot(session, stats.sessionId);
	const routed =
		stats.routedModels && Object.entries(stats.routedModels).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
	const rejected =
		stats.editRejections &&
		Object.entries(stats.editRejections).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
	const now = Date.now();
	const context = session.getContextUsage();
	const cache = session.getPromptCacheStatus(now, context?.tokens);
	const servers = host.lspServers?.map(({ name, status, error, fileTypes }) => ({
		name,
		status,
		error,
		types: fileTypes.join(", "),
	}));
	const mcp = host.mcpManager;
	const connections = mcp
		?.getConnectedServers()
		.map(name => ({ name, count: mcp.getConnection(name)?.tools?.length ?? 0 }));
	return {
		id: stats.sessionId,
		file: stats.sessionFile,
		local: session.localRoot,
		context,
		sections(native) {
			const sections: SessionSection[] = [];
			const locale = uiLocale();
			const number = (n: number) => n.toLocaleString(locale);
			const label = (key: keyof typeof messages, english: string) =>
				native ? translate(key, english, messages[key][1]) : t(key);
			const field = (name: string) => (native ? name : `${name}:`);
			const total = (text: string): SessionField => ({
				...row(label("status.command.total", "Total"), text),
				total: true,
			});
			const history: SessionField[] = [];
			for (const [i, build] of builds.entries()) {
				if (i > 0 && i <= hidden) {
					if (i === 1)
						history.push(
							row(t("status.command.otherBuilds", { last: hidden + 1 }), t("status.command.more", { hidden })),
						);
					continue;
				}
				const name =
					builds.length === 1
						? label("status.command.build", "Build")
						: t("status.command.buildNumber", { index: i + 1 });
				history.push(row(name, formatRuntimeIdentity(build)));
			}
			if (!sameRuntimeIdentity(builds.at(-1), running))
				history.push(row(label("status.command.runningBuild", "Running"), formatRuntimeIdentity(running)));
			if (history.length) sections.push({ kind: "builds", rows: history });
			sections.push({
				kind: "modes",
				head: t("status.command.modes"),
				rows: modes().map(([name, value]) => row(field(name), value)),
			});
			const fields = provider ? providerRows(provider, native) : [note(t("status.command.noModel"))];
			if (provider && routed) {
				const value: Part[] = [];
				for (const [id, count] of routed) {
					value.push({ t: (value.length ? ", " : "") + clean(id) });
					if (count > 1) value.push({ t: ` ×${count}`, s: "dim" });
				}
				fields.push({ label: label("status.command.served", "Served"), value });
			}
			sections.push({ kind: "provider", head: t("status.command.provider"), rows: fields });
			const counts = [
				row(label("status.command.user", "User"), String(stats.userMessages)),
				row(label("status.command.assistant", "Assistant"), String(stats.assistantMessages)),
				row(label("status.command.calls", "Tool calls"), String(stats.toolCalls)),
				row(label("status.command.results", "Tool results"), String(stats.toolResults)),
			];
			if (rejected) {
				const count = rejected.reduce((sum, [, n]) => sum + n, 0);
				const breakdown = rejected.map(([kind, n]) => `${clean(kind.replaceAll("_", " "))} ${n}`).join(", ");
				counts.push({
					label: label("status.command.rejections", "Edit rejections"),
					value: [{ t: `${count} ` }, { t: `(${breakdown})`, s: "dim" }],
				});
			}
			counts.push(total(String(stats.totalMessages)));
			sections.push({ kind: "messages", head: t("status.command.messages"), rows: counts });
			const tokens = [
				row(label("status.command.input", "Input"), number(stats.tokens.input)),
				row(label("status.command.output", "Output"), number(stats.tokens.output)),
			];
			if (stats.tokens.cacheRead > 0)
				tokens.push(row(label("status.command.cacheRead", "Cache read"), number(stats.tokens.cacheRead)));
			if (stats.tokens.cacheWrite > 0)
				tokens.push(row(label("status.command.cacheWrite", "Cache write"), number(stats.tokens.cacheWrite)));
			tokens.push(total(number(stats.tokens.total)));
			if (stats.tokensMissingCalls)
				tokens.push(
					row(label("status.command.uncounted", "Calls without token counts"), number(stats.tokensMissingCalls)),
				);
			sections.push({ kind: "tokens", head: t("status.command.tokens"), rows: tokens });
			if (cache)
				sections.push({
					kind: "cache",
					head: label("status.command.cache", "Prompt cache"),
					rows: promptCacheDetails(cache, now).map(detail => row(field(detail.label), detail.value, detail.tone)),
				});
			const cost: SessionField[] = [];
			if (stats.cost > 0) cost.push(total(`${native ? "$" : ""}${stats.cost.toFixed(4)}`));
			if (stats.aiu) {
				cost.push(row(label("status.command.reported", "AI credits (reported)"), formatAiuCredits(stats.aiu, 4)));
				if (stats.aiu.unknownCalls > 0)
					cost.push(
						row(label("status.command.unbilled", "Calls without billing frame"), number(stats.aiu.unknownCalls)),
					);
			}
			if (requests > 0) cost.push(row(label("status.command.premium", "Premium requests"), number(requests)));
			if (stats.credits) {
				const amount = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 4 });
				cost.push(
					row(label("status.command.credits", "Credits"), amount(stats.credits.cost)),
					row(label("status.command.committed", "Committed credits"), amount(stats.credits.committedCost)),
					row(label("status.command.acu", "Committed ACU"), amount(stats.credits.acuCost)),
				);
			}
			if (cost.length) sections.push({ kind: "cost", head: t("status.command.cost"), rows: cost });
			if (servers?.length) {
				const tones = { ready: "success", available: "dim", connecting: "warning", error: "error" } as const;
				sections.push({
					kind: "lsp",
					head: label("status.command.lsp", "LSP servers"),
					rows: servers.map(({ name, status, error, types }) => ({
						label: field(clean(name)),
						value: [
							{
								s: tones[status],
								t: t(`status.command.${status}`) + (status === "error" && error ? `: ${clean(error)}` : ""),
							},
							{ s: "dim", t: ` (${clean(types)})` },
						],
					})),
				});
			}
			if (connections)
				sections.push({
					kind: "mcp",
					head: label("status.command.mcp", "MCP servers"),
					rows: connections.length
						? connections.map(({ name, count }) => ({
								label: field(clean(name)),
								value: [
									{ s: "success", t: t("status.command.connected") },
									{ s: "dim", t: ` ${t("status.command.toolCount", { count })}` },
								],
							}))
						: [note(t("status.command.none"))],
				});
			return sections;
		},
	};
}
