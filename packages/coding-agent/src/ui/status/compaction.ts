import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { type compactionLabel as plainLabel, isCompactionMethod } from "../../session/compaction/labels";
import messages from "./compaction.messages.json" with { type: "json" };

const t = defineMessages(messages);

export const compactionLabel: typeof plainLabel = (method, phase, symbols, trigger) => {
	const kind = isCompactionMethod(method) ? method : "generic";
	const name = t(`status.compact.${kind}.${phase}`);
	const glyph = symbols?.symbol(`icon.compact.${kind}`);
	const label = glyph ? `${glyph} ${name}` : name;
	switch (trigger) {
		case "cold-resume":
			return `${label} ${symbols?.symbol("icon.compact.cold") || t("status.compact.cold")}`;
		case "idle-timer":
			return t("status.compact.idle", { label });
		case "model-switch":
			return t("status.compact.switch", { label });
		default:
			return label;
	}
};
