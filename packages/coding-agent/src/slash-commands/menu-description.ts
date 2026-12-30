import { defineMessages, translate, uiLocale } from "@oh-my-pi/pi-utils/i18n";
import type { SlashCommand } from "../autocomplete/autocomplete";
import type { LoadedCustomCommand } from "../extensibility/custom-commands/types";
import type { RegisteredCommand } from "../extensibility/extensions/types";
import type { FileSlashCommand } from "../extensibility/slash-commands";
import copy from "./menu.messages.json" with { type: "json" };

const t = defineMessages(copy);
type Description = Pick<SlashCommand, "description" | "searchDescriptions">;
type FileDescription = Pick<FileSlashCommand, "name" | "source" | "description" | "descriptionTranslations">;

function searchable(description: string, original: string, chinese?: string): Description {
	const searchDescriptions: string[] = [];
	if (original !== description) searchDescriptions.push(original.toLowerCase());
	if (chinese && chinese !== description && chinese !== original) searchDescriptions.push(chinese.toLowerCase());
	return searchDescriptions.length ? { description, searchDescriptions } : { description };
}

export function extensionCommandText(
	command: Pick<RegisteredCommand, "description" | "descriptionTranslations">,
): string | undefined {
	return command.descriptionTranslations?.[uiLocale()] ?? command.description;
}

function bundledKey({ command, source }: Pick<LoadedCustomCommand, "command" | "source">) {
	const name = command.name;
	return source === "bundled" && (name === "annotate" || name === "review" || name === "green")
		? (`commandMenu.${name}` as const)
		: undefined;
}

export function customCommandText(loaded: Pick<LoadedCustomCommand, "command" | "source">): string {
	const key = bundledKey(loaded);
	return key ? translate(key, loaded.command.description, copy[key][1]) : loaded.command.description;
}

function isBundledInit(command: FileDescription): boolean {
	return command.source === "bundled" && command.name === "init";
}

export function fileCommandText(command: FileDescription): string {
	return isBundledInit(command)
		? translate("commandMenu.init", command.description, copy["commandMenu.init"][1])
		: (command.descriptionTranslations?.[uiLocale()] ?? command.description);
}

export function extensionDescription(
	command: Pick<RegisteredCommand, "description" | "descriptionTranslations">,
): Description {
	const original = command.description ?? copy["commandMenu.extension"][0];
	return searchable(
		extensionCommandText(command) ?? t("commandMenu.extension"),
		original,
		command.descriptionTranslations?.["zh-Hans"],
	);
}

export function customDescription({ command, source }: Pick<LoadedCustomCommand, "command" | "source">): Description {
	const key = bundledKey({ command, source });
	const description = key ? t(key) : command.description;
	const label = t("commandMenu.origin", { description, source: t(`commandMenu.source.${source}`) });
	return key ? searchable(label, command.description, copy[key][1]) : { description: label };
}

export function fileDescription(command: FileDescription): Description {
	const chinese = isBundledInit(command) ? copy["commandMenu.init"][1] : command.descriptionTranslations?.["zh-Hans"];
	return searchable(fileCommandText(command), command.description, chinese);
}
