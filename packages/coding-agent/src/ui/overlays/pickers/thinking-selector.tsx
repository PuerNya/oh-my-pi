/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The thinking level selector: the configured levels the model offers, each
 * with a depth meter (off empty to max full; non-depth modes have none).
 */
import { Effort, STANDARD_EFFORTS } from "@oh-my-pi/pi-catalog/effort";
import type { JSXNode } from "@oh-my-pi/pi-tui";
import type { TspPickerItem } from "@oh-my-pi/pi-wire";
import { AUTO_THINKING } from "../../../thinking/levels";
import { thinkingLabel, thinkingDescription } from "./model-labels";
import type { ConfiguredThinkingLevel } from "../../../utils/render-utils";
import { SelectSheet } from "./select-sheet";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "./thinking-selector.messages.json" with { type: "json" };

const t = defineMessages(messages);

export interface ThinkingSelectorProps {
	readonly current: ConfiguredThinkingLevel | undefined;
	readonly levels: readonly ConfiguredThinkingLevel[];
	onSelect(level: ConfiguredThinkingLevel): void;
	onCancel(): void;
}

export function ThinkingSelector(props: ThinkingSelectorProps): JSXNode {
	const items: TspPickerItem[] = props.levels.map(level => {
		const item: TspPickerItem = { id: level, label: thinkingLabel(level), detail: thinkingDescription(level) };
		if (level === AUTO_THINKING || level === Effort.Ultra || level === Effort.Persistent) return item;
		const depth =
			level === "off" || level === "inherit" ? 0 : (STANDARD_EFFORTS.indexOf(level) + 1) / STANDARD_EFFORTS.length;
		return { ...item, facts: { depth } };
	});
	return (
		<SelectSheet
			title={t("ui.thinking-selector.title")}
			icon="brain"
			noun={t("ui.thinking-selector.levels")}
			items={items}
			current={props.current ? [props.current] : []}
			columns={[{ id: "depth", format: "bar" }]}
			term={{ title: t("ui.thinking-selector.heading"), hint: null }}
			onPick={id => props.onSelect(id as ConfiguredThinkingLevel)}
			onCancel={props.onCancel}
		/>
	);
}
