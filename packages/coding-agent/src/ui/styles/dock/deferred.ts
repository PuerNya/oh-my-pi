/** Deferred command preview (`col` `omp.hud.deferred`): the queued panels capped to a row budget, then a dim note. */
import type { UiNode } from "@oh-my-pi/pi-tui";
import { type Block, defineRolePainter, EMPTY_BLOCK, type PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { truncate } from "@oh-my-pi/pi-tui/text/width";
import { keyLabel } from "../../keys/hints";
import { type DeferredCommandModel, queuedOutputs } from "../../dock/deferred";
import { termOf } from "../messages/fill";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "../../dock/queue.messages.json" with { type: "json" };

const t = defineMessages(messages);

function paintDeferred(node: UiNode, cx: PaintContext): Block {
	const model = termOf<{ deferred: DeferredCommandModel }>(node).deferred;
	const panels = node.children()[0];
	if (!model || !panels) return EMPTY_BLOCK;
	const rows: string[] = [];
	for (const child of panels.children()) rows.push(...cx.paint(child, cx.width).rows);
	const queued = queuedOutputs(model.commands());
	const maxRows = model.maxRows();
	const key = keyLabel(cx.theme, model.dismissKey());
	const dim = (text: string): string => truncate(cx.theme.fg("dim", text), cx.width);
	if (rows.length <= maxRows)
		return {
			rows: ["", ...rows, dim(t("dock.deferred.repeat", { queued, key }))],
		};
	const shown = rows.slice(0, Math.max(1, maxRows - 1));
	const hidden = rows.length - shown.length;
	return {
		rows: ["", ...shown, dim(t("dock.deferred.more", { hidden, queued, key }))],
	};
}

defineRolePainter("col", "omp.hud.deferred", paintDeferred);
