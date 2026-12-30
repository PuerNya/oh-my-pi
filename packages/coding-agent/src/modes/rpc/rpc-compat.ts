import type { Model } from "@oh-my-pi/pi-ai";
import { Effort, resolveUltraEffort } from "@oh-my-pi/pi-catalog/effort";
import { isRecord } from "@oh-my-pi/pi-utils";
import type { SessionEntry } from "../../session/session-entries";
import type { RpcResponse } from "./rpc-types";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "./rpc-compat.messages.json" with { type: "json" };

const t = defineMessages(messages);

function legacyDepth(model?: Model) {
	const thinking = model?.thinking;
	return resolveUltraEffort(thinking?.efforts ?? [], thinking?.effortMap?.ultra);
}

function legacyModel(model: Model): Model {
	const thinking = model.thinking;
	if (!thinking || (!thinking.efforts.includes(Effort.Ultra) && thinking.defaultLevel !== Effort.Ultra)) return model;
	return {
		...model,
		thinking: {
			...thinking,
			efforts: thinking.efforts.filter(level => level !== Effort.Ultra),
			...(thinking.defaultLevel === Effort.Ultra && { defaultLevel: legacyDepth(model) }),
		},
	};
}

function legacyEvent(event: Record<string, unknown>, model?: Model) {
	if (event.type !== "thinking_level_changed" && event.type !== "config_update") return event;
	const projected = { ...event };
	if (event.type === "config_update" && event.model) projected.model = legacyModel(event.model as Model);
	for (const key of ["thinkingLevel", "configured", "resolved"]) {
		if (event[key] === Effort.Ultra) projected[key] = legacyDepth(model);
	}
	return projected;
}

/** Project only closed wire enums. History, tool payloads and other user JSON are opaque. */
export function legacyThinkingFrame(frame: object, model?: Model): object {
	if (!isRecord(frame)) return frame;
	if (frame.type === "subagent_event" && isRecord(frame.payload) && isRecord(frame.payload.event)) {
		const event = legacyEvent(frame.payload.event);
		return event === frame.payload.event ? frame : { ...frame, payload: { ...frame.payload, event } };
	}
	if (frame.type !== "response") return legacyEvent(frame, model);
	const response = frame as RpcResponse;
	if (!response.success) return frame;
	switch (response.command) {
		case "get_available_models":
			return { ...response, data: { models: response.data.models.map(legacyModel) } };
		case "set_model":
			return { ...response, data: legacyModel(response.data) };
		case "get_state":
		case "cycle_model": {
			const data = response.data;
			if (!data) return frame;
			return {
				...response,
				data: {
					...data,
					...(data.model && { model: legacyModel(data.model) }),
					...(data.thinkingLevel === Effort.Ultra && { thinkingLevel: legacyDepth(data.model) }),
					...("configuredThinkingLevel" in data &&
						data.configuredThinkingLevel === Effort.Ultra && {
							configuredThinkingLevel: legacyDepth(data.model),
						}),
					...("thinkingLevels" in data &&
						data.thinkingLevels && {
							thinkingLevels: data.thinkingLevels.filter(level => level !== Effort.Ultra),
						}),
				},
			};
		}
		case "get_model_picker": {
			const rows = response.data.rows.map(row => {
				if (!row.thinking?.includes(Effort.Ultra) && row.thinkingLevel !== Effort.Ultra) return row;
				const thinking = row.thinking?.filter(level => level !== Effort.Ultra);
				const thinkingLevel =
					row.thinkingLevel === Effort.Ultra
						? thinking?.findLast(
								level =>
									level !== Effort.Persistent && level !== "auto" && level !== "off" && level !== "inherit",
							)
						: row.thinkingLevel;
				return { ...row, thinking, thinkingLevel };
			});
			return { ...response, data: { ...response.data, rows } };
		}
		case "get_available_thinking_levels":
			return { ...response, data: { levels: response.data.levels.filter(level => level !== Effort.Ultra) } };
		case "cycle_thinking_level":
			return response.data?.level === Effort.Ultra ? { ...response, data: { level: legacyDepth(model) } } : frame;
		default:
			return frame;
	}
}

/**
 * Slice canonical append-history for the Pi-compatible `get_entries` command.
 *
 * Delegates to the canonical `SessionManager` entry list (append order) and
 * applies only the `since` cursor — never a second history/indexing layer.
 *
 * - no `since` → all entries in append order;
 * - `since` → entries strictly after the matching durable entry;
 * - unknown `since` → throws; the caller maps it to an explicit RPC failure;
 * - always passes through the current `leafId` unchanged.
 */
export function selectRpcEntries(
	entries: readonly SessionEntry[],
	leafId: string | null,
	since?: string,
): { entries: SessionEntry[]; leafId: string | null } {
	if (since === undefined) return { entries: [...entries], leafId };
	const index = entries.findIndex(entry => entry.id === since);
	if (index === -1) throw new Error(t("rpc.entries.cursor", { since }));
	return { entries: entries.slice(index + 1), leafId };
}
