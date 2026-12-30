/** The session-info box: the report text wrapped and scrolled inside a `Session Info` box, then the key hint. */
import { type Block, defineRolePainter, EMPTY_BLOCK } from "@oh-my-pi/pi-tui/term/paint";
import { padTo, wrap } from "@oh-my-pi/pi-tui/text/width";
import { bindingGlyph, boxRows, selectNavGlyphs, termOf } from "./common";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "../../../modes/controllers/command-controller.messages.json" with { type: "json" };

const t = defineMessages(messages);

interface InfoTerm {
	readonly lines: string[];
	readonly viewport: number;
	readonly offset: number;
}

/** Rows around the body: top border, rule, hint, bottom border. */
export function sessionInfoViewport(rows: number): number {
	return Math.max(1, rows - 4);
}

/** Compute both the painted rows and the scroll limit from the same wrapping. */
export function sessionInfoLines(text: string, columns: number, viewport: number): string[] {
	if (columns < 6) return [];
	const lines = text.split("\n");
	const layout = (width: number) => lines.flatMap(line => (line === "" ? [""] : wrap(line, width)));
	const body = layout(columns - 4);
	return body.length > viewport ? layout(columns - 5) : body;
}

defineRolePainter("col", "omp.info", (node, cx): Block => {
	const theme = cx.theme;
	if (cx.width < 6) return EMPTY_BLOCK;
	const term = termOf<InfoTerm>(node);
	if (!term.lines || term.viewport === undefined) return EMPTY_BLOCK;
	const inner = cx.width - 4;
	const { viewport } = term;
	let body = term.lines;
	if (body.length > viewport) {
		const total = body.length;
		const start = Math.max(0, Math.min(term.offset ?? 0, total - viewport));
		const thumb = Math.max(1, Math.round((viewport * viewport) / total));
		const at = Math.round((start / (total - viewport)) * (viewport - thumb));
		body = body
			.slice(start, start + viewport)
			.map(
				(row, i) =>
					`${padTo(row, inner - 1)}${i >= at && i < at + thumb ? theme.fg("accent", "█") : theme.fg("dim", "│")}`,
			);
	}
	const box = theme.symbols.box;
	const rows = boxRows(
		theme,
		t("status.command.sessionBox"),
		[
			...body,
			"\u0000",
			theme.fg(
				"dim",
				t("status.command.scrollHint", {
					scroll: selectNavGlyphs(),
					close: bindingGlyph("tui.select.cancel", "escape"),
				}),
			),
		],
		cx.width,
	);
	const ruleAt = rows.findIndex(row => row.includes("\u0000"));
	rows[ruleAt] = theme.fg("border", `${box.teeRight}${box.horizontal.repeat(cx.width - 2)}${box.teeLeft}`);
	return { rows };
});
