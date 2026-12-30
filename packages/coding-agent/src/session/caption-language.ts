import { uiLocale } from "@oh-my-pi/pi-utils/i18n";
import { cleanTinyMessage } from "../tiny/message-preproc";
import { LANGUAGE_BY_NAME } from "../utils/language-names";
import type { SessionEntry } from "./session-entries";
import { textContent, userTurnDraft } from "./transcript/transcript-entry";

const englishLanguageRequest =
	/\b(?:(?:answer|reply|respond|summarize|output|speak|write(?: (?:the|your))?(?: (?:caption|summary|response))?)\s+(?:in|using)|use)\s+(?:(simplified|traditional|brazilian)\s+)?([a-z]{4,})\b/gi;
const chineseRequests = new Map([
	["中文", "zh-Hans"],
	["简体中文", "zh-Hans"],
	["简体", "zh-Hans"],
	["繁體中文", "zh-Hant"],
	["繁体中文", "zh-Hant"],
	["繁體", "zh-Hant"],
	["繁体", "zh-Hant"],
	["英文", "en"],
	["英语", "en"],
	["英語", "en"],
	["日文", "ja"],
	["日语", "ja"],
	["日語", "ja"],
	["韩语", "ko"],
	["韩文", "ko"],
	["法语", "fr"],
	["法文", "fr"],
	["德语", "de"],
	["德文", "de"],
	["西班牙语", "es"],
	["葡萄牙语", "pt"],
	["俄语", "ru"],
	["意大利语", "it"],
	["阿拉伯语", "ar"],
]);

function requestedLocale(text: string): string | undefined {
	for (const match of text.matchAll(englishLanguageRequest)) {
		const preceding = text.slice(Math.max(0, match.index - 32), match.index);
		if (/\b(?:not|don['’]?t|never|avoid)\s+(?:\w+\s+){0,2}$/i.test(preceding)) continue;
		const name = match[2]!.toLowerCase();
		if (name === "chinese") return match[1]?.toLowerCase() === "traditional" ? "zh-Hant" : "zh-Hans";
		const language = LANGUAGE_BY_NAME.get(name);
		if (language) return language;
	}
	const chinese =
		/(?:^|[\s，。！？,;；]|请|請)(?:使用|用|以)\s*([\p{Script=Han}]{2,6}?)(?=\s*(?:回答|回复|回覆|回应|作答|输出|总结|解释|說明|说明|寫|写|$|[，。！？,;；]))/u.exec(
			text,
		);
	return chinese ? chineseRequests.get(chinese[1]!) : undefined;
}

/** Ignore fenced and inline code, blockquotes, URLs, and paths before applying language cues. */
function inputLocale(raw: string): string | undefined {
	const text = cleanTinyMessage(raw, { keepCodeOnly: false }).replace(
		/`[^`\n]*`|^\s*>.*$|(?:^|\s)(?:https?:\/\/|[./@]|\S*[/\\])\S*/gm,
		" ",
	);
	const explicit = requestedLocale(text);
	if (explicit) return explicit;
	if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return "ja";
	if (/\p{Script=Hangul}/u.test(text)) return "ko";
	if (/\p{Script=Han}/u.test(text))
		return /[請這個問題幫檢為麼體說語檔錯誤執輸開啟]/u.test(text) ? "zh-Hant" : "zh-Hans";
	if (/\p{Script=Cyrillic}/u.test(text)) return /[іїєґ]/iu.test(text) ? "uk" : "ru";
	if (/\p{Script=Arabic}/u.test(text)) return "ar";
	if (/\p{Script=Hebrew}/u.test(text)) return "he";
	if (/\p{Script=Greek}/u.test(text)) return "el";
	if (/\p{Script=Devanagari}/u.test(text)) return "hi";
	if (/\p{Script=Thai}/u.test(text)) return "th";
	if (/\b(?:le|les|une|des|pour|avec|pourquoi|est-ce|peux-tu|corrige)\b/i.test(text)) return "fr";
	if (/\b(?:der|die|das|den|bitte|warum|nicht|kannst|fehler)\b/i.test(text)) return "de";
	if (/\b(?:el|los|las|una|puedes|arregla|explica|quiero)\b|[¿¡]/i.test(text)) return "es";
	if (/\b(?:por favor|você|nao|não|corrija|explique|uma)\b/i.test(text)) return "pt";
	if (/\b(?:il|gli|della|puoi|perché|spiega)\b/i.test(text)) return "it";
	if (
		/\b(?:the|this|that|these|please|can|could|would|why|what|how|which|should|is|are|it|my|we|explain|fix|check|continue|summarize|review|implement|update|help|run|show|add|remove|build|reply|answer)\b/i.test(
			text,
		)
	)
		return "en";
	return undefined;
}

/** Prefer this branch's operator input over the spawn language. A reset discards both. */
export function captionLocale(branch: readonly SessionEntry[], fallback: string): string {
	let inherited: string | undefined;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i]!;
		if (entry.type === "reset_boundary") return fallback;
		if (entry.type === "session_init") inherited ??= entry.captionLocale;
		let text: string | undefined;
		if (entry.type === "message" && entry.message.role === "user") {
			const message = entry.message;
			if (message.synthetic || message.attribution !== "user" || message.parentIrc || message.codexDialogue)
				continue;
			const prefix = Number(!!message.codexHarnessPrefix) + (message.codexFilePrefixLength ?? 0);
			const content = message.content;
			text = textContent(prefix && Array.isArray(content) ? content.slice(prefix) : content, "\n");
		} else if (entry.type === "custom_message" || (entry.type === "message" && entry.message.role === "custom")) {
			text = userTurnDraft(entry);
		}
		if (!text) continue;
		const locale = inputLocale(text);
		if (locale) return locale;
	}
	return inherited ?? fallback;
}

const languageNames = new Intl.DisplayNames("en", { type: "language", fallback: "none" });
/** Only a language name from Intl or a fixed script label enters the system prompt, never free-form input. */
export function captionLanguage(locale = uiLocale()): string {
	if (locale === "en" || locale === "en-US") return "English";
	if (locale === "zh-Hans") return "Simplified Chinese";
	if (locale === "zh-Hant") return "Traditional Chinese";
	if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale)) return "English";
	return languageNames.of(locale.split("-")[0]!) ?? "English";
}
