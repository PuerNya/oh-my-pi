import { formatMessage, type MessageValues } from "@oh-my-pi/pi-utils/locale";
import type { AnyUiMetadata } from "../config/settings-defs";

/** Preserve the authoritative English getter and expose its unexpanded template to language packs. */
export function description<const T extends Omit<AnyUiMetadata, "description">>(
	ui: T,
	template: string,
	values: () => MessageValues,
) {
	return {
		...ui,
		get description() {
			return formatMessage(template, values());
		},
		descriptionTemplate: template,
		descriptionValues: values,
	};
}
