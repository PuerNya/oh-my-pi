/** @jsxImportSource @oh-my-pi/pi-tui */
/** The session sheet and its terminal scroll state share one snapshot of the focused session. */
import { type Accessor, computed, type JSXNode, nativeRendering, signal, untrack } from "@oh-my-pi/pi-tui";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { formatNumber } from "@oh-my-pi/pi-utils";
import { defineMessages, uiLocale } from "@oh-my-pi/pi-utils/i18n";
import type { TspKvProps } from "@oh-my-pi/pi-wire";
import { matchesSelectCancel, selectKeyId } from "../../../config/keybindings/matchers";
import { sanitizeDisplaySingleLine } from "../../../extensibility/inventory/display-text";
import messages from "../../../modes/controllers/command-controller.messages.json" with { type: "json" };
import {
	renderSessionReport,
	sessionFieldLabel,
	type SessionReport,
	type SessionRow,
	type SessionStatsGroup,
} from "../../../modes/view-model/overlays/session-info";
import type { ContextUsage } from "../../../modes/view-model/status-line/types";
import { actionKeyId, cancelKbd } from "../../keys/hints";
import { keyTitle } from "../../styles/panels/common";
import { sessionInfoLines, sessionInfoViewport } from "../../styles/panels/session-info";
import { rowsRole, type SheetAttributes } from "../sheet";
import { ActionButton } from "./common";

const t = defineMessages(messages);
type TspKvItem = TspKvProps["items"][number];

function IdentityField(props: {
	field: "id" | "file" | "local";
	report: SessionReport;
	onCopy?: (text: string) => void;
}): JSXNode {
	const { field, onCopy } = props;
	const value = props.report[field];
	const style = field === "id" ? "mono" : value === undefined ? "muted" : "path";
	const text = value === undefined ? t("status.command.inMemory") : sanitizeDisplaySingleLine(value);
	const shown = <text grow={1} shrink={1} truncate="middle" spans={[{ s: style, t: text }]} />;
	const copy = field === "id" ? t("status.command.copySessionId") : t("status.command.copyLocation", { path: text });
	return (
		<row key={field} role="omp.info.field" align="center" gap="md">
			<text
				role="omp.info.label"
				min={{ w: 0.18 }}
				max={{ w: 0.3 }}
				shrink={0}
				wrap="word"
				spans={[{ t: sessionFieldLabel(field, true) }]}
			/>
			{onCopy && value !== undefined ? (
				<row
					key="value"
					role="omp.info.copy"
					align="center"
					gap="sm"
					grow={1}
					shrink={1}
					min={{ w: 0 }}
					title={copy}
					// Tern handles its built-in "copy" locally; this action needs the original, unabridged value.
					actions={{ click: "copy-field" }}
					onAction={act => {
						if (act === "copy-field") onCopy(value);
					}}
				>
					{shown}
					<icon role="omp.info.copy.ic" name="copy" aria={copy} />
				</row>
			) : (
				shown
			)}
		</row>
	);
}

function ContextMeter(props: { readonly usage: ContextUsage }): JSXNode {
	const { tokens, contextWindow, percent } = props.usage;
	const locale = uiLocale();
	const title = t("status.command.meter", {
		used: tokens.toLocaleString(locale),
		capacity: contextWindow.toLocaleString(locale),
	});
	return (
		<col key="context" role="omp.info.context" title={title}>
			<row key="head" role="omp.info.contextHead" align="baseline">
				<text grow={1} shrink={1} truncate="end" spans={[{ t: t("status.command.contextWindow") }]} />
				<text
					shrink={0}
					wrap="none"
					spans={[
						{ s: "mono muted", t: `${formatNumber(tokens)} / ${formatNumber(contextWindow)}` },
						{ t: "  " },
						{ s: "mono strong", t: `${Math.round(percent)}%` },
					]}
				/>
			</row>
			<meter
				key="meter"
				style="bar"
				size="md"
				value={Math.min(1, Math.max(0, percent / 100))}
				thresholds={{ warn: 0.7, bad: 0.9 }}
				title={title}
			/>
		</col>
	);
}

function entryRows(rows: readonly SessionRow[], mono: boolean): JSXNode[] {
	const out: JSXNode[] = [];
	let items: TspKvItem[] = [];
	const flush = (): void => {
		if (items.length === 0) return;
		out.push(<kv role={mono ? "omp.info.kv" : "omp.info.names"} layout="grid" items={items} />);
		items = [];
	};
	for (const entry of rows) {
		if (entry.label === undefined) {
			flush();
			out.push(<text role="omp.info.note" wrap="word" spans={entry.value} />);
			continue;
		}
		const v = mono ? entry.value.map(part => ({ ...part, s: part.s ? `${part.s} mono` : "mono" })) : entry.value;
		items.push({ k: entry.label, v });
	}
	flush();
	return out;
}

/**
 * Count groups as a two-column grid that stacks when narrow: each group goes
 * to the shorter column (report order holds when stacked), its Total last.
 */
function StatColumns(props: { readonly groups: readonly SessionStatsGroup[] }): JSXNode {
	const columns: { lines: number; children: JSXNode[] }[] = [
		{ lines: 0, children: [] },
		{ lines: 0, children: [] },
	];
	for (const group of props.groups) {
		const items: TspKvItem[] = [];
		let total: TspKvItem | undefined;
		for (const row of group.rows) {
			const item = { k: row.label, v: row.value.map(part => ({ t: part.t, s: part.s ?? "mono" })) };
			if (row.total && group.rows.length > 1) total = item;
			else items.push(item);
		}
		// Ties go right, so the stacked order (left, then right) stays the report's.
		const column = columns[0]!.lines === 0 || columns[0]!.lines < columns[1]!.lines ? columns[0]! : columns[1]!;
		column.lines += group.rows.length + 2;
		column.children.push(
			<section key={group.kind} role="omp.info.group" head={group.head}>
				<kv role="omp.info.nums" layout="grid" items={items} />
				{total && <kv role="omp.info.total" layout="grid" items={[total]} />}
			</section>,
		);
	}
	return (
		<row key={`stats-${props.groups[0]!.kind}`} role="omp.info.stats" align="start" wrap>
			{columns
				.filter(column => column.children.length > 0)
				.map((column, index) => (
					<col key={`c${index}`} role="omp.info.column">
						{column.children}
					</col>
				))}
		</row>
	);
}

function nativeGroups({ report, onCopy }: SessionInfoProps): JSXNode[] {
	const out: JSXNode[] = [
		<col key="identity" role="omp.info.identity">
			{(["id", "file", "local"] as const).map(field => (
				<IdentityField field={field} report={report} onCopy={onCopy} />
			))}
		</col>,
	];
	const { context } = report;
	let stats: SessionStatsGroup[] = [];
	const flush = () => {
		if (stats.length) out.push(<StatColumns groups={stats} />);
		stats = [];
	};
	for (const group of report.sections(true)) {
		if (group.kind === "messages" || group.kind === "tokens" || group.kind === "cost") {
			stats.push(group);
			continue;
		}
		flush();
		if (group.kind === "builds") {
			for (const item of group.rows) out.push(<kv role="omp.info.kv" items={[{ k: item.label, v: item.value }]} />);
			continue;
		}
		if (group.kind === "modes" && context && context.contextWindow > 0) out.push(<ContextMeter usage={context} />);
		out.push(
			<section key={group.kind} role="omp.info.group" head={group.head}>
				{entryRows(group.rows, group.kind === "provider")}
			</section>,
		);
	}
	flush();
	return out;
}

export const SESSION_INFO_SHEET: SheetAttributes = {
	role: "omp.overlay.sessionInfo",
	size: "md",
	anchor: "center",
	head: () => t("status.command.sessionInfo"),
};

export interface SessionInfoProps {
	readonly report: SessionReport;
	readonly size: Accessor<{ columns: number; rows: number }>;
	onClose(): void;
	onCopy?(text: string): void;
}

export function SessionInfo(props: SessionInfoProps): JSXNode {
	const offset = signal(0);
	const viewport = () => sessionInfoViewport(props.size().rows);
	const text = computed(() => renderSessionReport(props.report, currentTheme()));
	const lines = computed(() => sessionInfoLines(text(), props.size().columns, viewport()));
	const move = (delta: number) => {
		const max = Math.max(0, untrack(lines).length - untrack(viewport));
		offset.set(Math.max(0, Math.min(max, Math.min(max, untrack(offset)) + delta)));
	};
	return (
		<col
			role={rowsRole("omp.info")}
			gap="md"
			// The terminal's box sits on the bottom rows, under what the transcript shows.
			term={() => ({ lines: lines(), viewport: viewport(), offset: offset(), anchor: "bottom" })}
			onKey={key => {
				// Escape always closes the info box, whatever the cancel binding is.
				if (matchesSelectCancel(key) || key.id === "escape") {
					props.onClose();
					return true;
				}
				switch (selectKeyId(key)) {
					case "down":
						move(1);
						return true;
					case "up":
						move(-1);
						return true;
					case "pageDown":
						move(untrack(viewport));
						return true;
					case "pageUp":
						move(-untrack(viewport));
						return true;
				}
				return false;
			}}
			onAction={act => {
				if (act === "close") props.onClose();
			}}
		>
			{() => (nativeRendering() ? nativeGroups(props) : null)}
			<row key="actions" role="omp.actions" align="center" gap="sm">
				<spacer grow={1} />
				<ActionButton
					id="close"
					label={() => t("status.command.close")}
					title={() => `${t("status.command.close")}  ${keyTitle(actionKeyId("tui.select.cancel", "escape"))}`}
					keys={cancelKbd()}
				/>
			</row>
		</col>
	);
}
