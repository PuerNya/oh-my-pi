import { defineMessages, translate } from "@oh-my-pi/pi-utils/i18n";
import chinese from "../i18n/commands.zh-Hans.json" with { type: "json" };
import copy from "./slash.messages.json" with { type: "json" };

export const t = defineMessages(copy);
export const chineseDescriptions: Readonly<Record<string, string>> = chinese;

export function subcommandDescription(command: string, name: string, english: string): string {
	const key = `commands.${command}.subcommands.${name.replaceAll(" ", ".")}.description`;
	return translate(key, english, chineseDescriptions[key]);
}
