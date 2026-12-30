/** `read-url`: a pending status row, or a frame with the metadata and a content preview. */
import { cardText, cardCount, formatFullOutputReference } from "../../tools/card-text";
import type { UiNode } from "@oh-my-pi/pi-tui";
import type { Block, PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { displayLines } from "@oh-my-pi/pi-tui/text/sanitize";
import { wrap } from "@oh-my-pi/pi-tui/text/width";

import type { ReadUrlTerm } from "../../tools/read-url";
import { webLink } from "./file-common";
import { expandHint, frameRows, outcomeBg, statusIcon, statusLine } from "./frame";
import { defineToolLook, isExpanded, toolProps } from "./look";

function paintReadUrl(node: UiNode, cx: PaintContext): Block {
	const props = toolProps(node);
	const term = props.term as Partial<ReadUrlTerm> | undefined;
	const theme = cx.theme;
	const width = cx.width;
	const description = term?.description ? webLink(cx, term.description, term.link) : undefined;
	if (!term || term.phase === "call") {
		const line = statusLine(theme, {
			glyph: statusIcon(cx, "pending"),
			title: cardText("toolCard.read"),
			...(description ? { description } : {}),
			...(term?.raw ? { meta: ["raw"] } : {}),
		});
		return { rows: wrap(line, width) };
	}
	if (term.phase === "error") {
		return {
			rows: frameRows(theme, width, {
				head: statusLine(theme, {
					glyph: statusIcon(cx, "error"),
					title: cardText("toolCard.read"),
					...(description ? { description } : {}),
				}),
				sections: [{ lines: displayLines(term.error ?? "").map(line => theme.fg("error", line)) }],
				border: "error",
				bg: outcomeBg("error"),
			}),
		};
	}
	const truncated = term.truncated === true;
	const muted = (text: string): string => theme.fg("muted", text);
	const metadata = [
		`${muted(cardText("toolCard.contentType"))} ${term.contentType}`,
		`${muted(cardText("toolCard.method"))} ${term.method}`,
	];
	if (term.redirected)
		metadata.push(
			`${muted(cardText("toolCard.finalUrl"))} ${webLink(cx, theme.fg("mdLinkUrl", term.finalUrl ?? ""), term.finalUrl)}`,
		);
	const lineCount = term.lineCount ?? 0;
	metadata.push(`${muted(cardText("toolCard.linesLabel"))} ${cardCount(lineCount, "line")}`);
	metadata.push(`${muted(cardText("toolCard.charsLabel"))} ${term.charCount ?? 0}`);
	if (truncated) {
		metadata.push(`${statusIcon(cx, "warning")} ${theme.fg("warning", cardText("toolCard.truncatedOutput"))}`);
		if (term.artifactId) metadata.push(theme.fg("warning", formatFullOutputReference(term.artifactId)));
	}
	if (term.notes && term.notes.length > 0)
		metadata.push(`${muted(cardText("toolCard.notes"))} ${term.notes.join("; ")}`);
	const expanded = isExpanded(props);
	const lines = term.lines ?? [];
	const limit = expanded ? 12 : 3;
	const shown = lines
		.slice(0, limit)
		.flatMap(displayLines)
		.map(line => line.trimEnd());
	const preview =
		shown.length > 0 ? shown.map(line => theme.fg("dim", line)) : [theme.fg("dim", cardText("toolCard.noContent"))];
	const remaining = Math.max(0, lines.length - Math.min(lines.length, limit));
	if (remaining > 0)
		preview.push(
			muted(`… ${cardText("toolCard.moreLines", { count: remaining })}${expanded ? "" : ` ${expandHint(theme)}`}`),
		);
	return {
		rows: frameRows(theme, width, {
			head: statusLine(theme, {
				glyph: statusIcon(cx, truncated ? "warning" : "success"),
				title: cardText("toolCard.read"),
				...(description ? { description } : {}),
			}),
			sections: [
				{ label: theme.fg("toolTitle", cardText("toolCard.metadata")), lines: metadata },
				{ label: theme.fg("toolTitle", cardText("toolCard.preview")), lines: preview },
			],
			border: truncated ? "warning" : "dim",
		}),
	};
}

defineToolLook("read-url", { paint: paintReadUrl, margin: true });
