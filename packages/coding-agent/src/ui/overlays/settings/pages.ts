/** The settings window's pages: label and lead sentence per settings tab. */
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import copy from "./pages.messages.json" with { type: "json" };
import type { SettingTab } from "../../../config/settings-defs";

const t = defineMessages(copy);

/** A settings page's title and the sentence under it. */
export interface SettingsPage {
	readonly label: string;
	readonly lead: string;
}

export const SETTINGS_PAGES: Readonly<Record<SettingTab, SettingsPage>> = {
	appearance: {
		get label() {
			return t("pages.appearance.label");
		},
		get lead() {
			return t("pages.appearance.lead");
		},
	},
	model: {
		get label() {
			return t("pages.model.label");
		},
		get lead() {
			return t("pages.model.lead");
		},
	},
	interaction: {
		get label() {
			return t("pages.interaction.label");
		},
		get lead() {
			return t("pages.interaction.lead");
		},
	},
	context: {
		get label() {
			return t("pages.context.label");
		},
		get lead() {
			return t("pages.context.lead");
		},
	},
	memory: {
		get label() {
			return t("pages.memory.label");
		},
		get lead() {
			return t("pages.memory.lead");
		},
	},
	files: {
		get label() {
			return t("pages.files.label");
		},
		get lead() {
			return t("pages.files.lead");
		},
	},
	shell: {
		get label() {
			return t("pages.shell.label");
		},
		get lead() {
			return t("pages.shell.lead");
		},
	},
	tools: {
		get label() {
			return t("pages.tools.label");
		},
		get lead() {
			return t("pages.tools.lead");
		},
	},
	tasks: {
		get label() {
			return t("pages.tasks.label");
		},
		get lead() {
			return t("pages.tasks.lead");
		},
	},
	providers: {
		get label() {
			return t("pages.providers.label");
		},
		get lead() {
			return t("pages.providers.lead");
		},
	},
};
