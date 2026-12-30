import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "./segments.messages.json" with { type: "json" };

const t = defineMessages(messages);

export function effortLabel(level: string): string {
	switch (level) {
		case "off":
			return t("status.segment.effort.off");
		case "auto":
			return t("status.segment.effort.auto");
		case "minimal":
			return t("status.segment.effort.minimal");
		case "low":
			return t("status.segment.effort.low");
		case "medium":
			return t("status.segment.effort.medium");
		case "high":
			return t("status.segment.effort.high");
		case "xhigh":
			return t("status.segment.effort.xhigh");
		case "persistent":
			return t("status.segment.effort.persistent");
		case "max":
			return t("status.segment.effort.max");
		default:
			return level;
	}
}
