import { translate } from "@oh-my-pi/pi-utils/i18n";
import type { AnyUiMetadata, SubmenuOption } from "../config/settings-defs";
import display from "./settings-display.zh-Hans.json" with { type: "json" };
import model from "./settings-model.zh-Hans.json" with { type: "json" };
import tools from "./settings-tools.zh-Hans.json" with { type: "json" };

function settingCatalog(tab: AnyUiMetadata["tab"]): Readonly<Record<string, string>> {
	return tab === "tools" || tab === "providers" || tab === "tasks"
		? tools
		: tab === "model" || tab === "context" || tab === "memory"
			? model
			: display;
}

export function enumOptionLabel(
	def: { path: string; tab: AnyUiMetadata["tab"] },
	value: string,
	fallback: string,
): string {
	const key = `settings.${def.path}.options.${value}.label`;
	return translate(key, fallback, settingCatalog(def.tab)[key] ?? fallback);
}

/** Resolve panel copy without mutating the registry also read by JSON, cfg:// and extensions. */
export function localizeSettingUi(id: string, ui: AnyUiMetadata): AnyUiMetadata {
	const catalog = settingCatalog(ui.tab);
	const prefix = `settings.${id}`;
	const text = (key: string, source: string) => translate(key, source, catalog[key]);
	const option = (item: SubmenuOption): SubmenuOption => {
		const key = `${prefix}.options.${item.value}`;
		return {
			...item,
			label: text(`${key}.label`, item.label),
			...(item.description !== undefined && { description: text(`${key}.description`, item.description) }),
		};
	};
	return {
		...ui,
		label: text(`${prefix}.label`, ui.label),
		get description() {
			const key = `${prefix}.description`;
			return translate(key, ui.descriptionTemplate ?? ui.description, catalog[key], ui.descriptionValues?.());
		},
		...(ui.warning !== undefined && { warning: text(`${prefix}.warning`, ui.warning) }),
		...(ui.options && ui.options !== "runtime" && { options: ui.options.map(option) }),
	};
}
