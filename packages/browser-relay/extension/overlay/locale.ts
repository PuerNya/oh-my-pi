import { browserMessages, resolveLocale } from "@oh-my-pi/pi-utils/locale";
import copy from "./overlay.messages.json" with { type: "json" };

export let t = browserMessages(copy, resolveLocale(undefined, navigator.language));

export function setOverlayLanguage(language: unknown): void {
	t = browserMessages(copy, resolveLocale(typeof language === "string" ? language : undefined, navigator.language));
}
