import { AsyncLocalStorage } from "node:async_hooks";
import {
	type MessageCatalog,
	type MessageValues,
	type Translate,
	formatMessage,
	messageSignature,
	resolveLocale,
} from "./locale";

export interface LocaleSnapshot {
	readonly locale: string;
	readonly messages?: ReadonlyMap<string, string>;
}

/** Owned by a single invocation. Captured asynchronous callbacks see later changes to their own host only. */
export interface LanguageScope {
	current: LocaleSnapshot;
	readonly override?: string;
	/** Subscribe the active UI computation to this host's language revision. */
	track?: () => void;
	changed?: () => void;
}

const languages = new AsyncLocalStorage<LanguageScope>();
export function languageScope(): LanguageScope | undefined {
	return languages.getStore();
}

/** Run a CLI, host or test with a language independent of every other invocation. */
export function withLocale<T>(locale: string | LanguageScope, fn: () => T): T {
	return languages.run(typeof locale === "string" ? { current: { locale: resolveLocale(locale) } } : locale, fn);
}

export function uiLocale(): string {
	const scope = languageScope();
	scope?.track?.();
	return scope?.current.locale ?? "en-US";
}

/** Consent and destructive actions cannot be relabelled by a third-party language pack. */
export function protectedMessage(key: string): boolean {
	return (
		/^(?:approval|security|onboarding\.(?:reset|oauth|signin)|settings\.(?:externalThinking|tools\.(?:approval\w*|restrictedFolders)|(?:codex|claude)Resets|security|.*\.warning$))(?:\.|$)/.test(
			key,
		) || /\.(?:confirm|delete|destroy|revoke|approval|permanent|trust|grant|allow|charge|billing)/i.test(key)
	);
}

/** Render existing English metadata without changing its programmatic consumers. */
export function translate(key: string, english: string, chinese?: string, values?: MessageValues): string {
	const scope = languageScope();
	scope?.track?.();
	const snapshot = scope?.current;
	const custom = snapshot?.messages?.get(key);
	if (custom !== undefined && !protectedMessage(key) && messageSignature(custom) === messageSignature(english)) {
		return formatMessage(custom, values);
	}
	return formatMessage(snapshot?.locale === "zh-Hans" && chinese !== undefined ? chinese : english, values);
}

/** Keys are inferred from the adjacent JSON catalog. Resolve on use, not at module initialization. */
export function defineMessages<C extends MessageCatalog>(catalog: C): Translate<C> {
	return (key, values) => {
		const entry = catalog[key];
		return translate(key, entry[0], entry[1], values);
	};
}
