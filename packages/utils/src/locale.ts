/** Pure catalog operations shared by terminal and browser clients. No settings or process imports. */
export type MessageCatalog = Readonly<Record<string, readonly string[]>>;
export type MessageValues = Readonly<Record<string, string | number>>;
export type Translate<C extends MessageCatalog> = (key: keyof C & string, values?: MessageValues) => string;

/** Normalize POSIX locales and BCP 47 tags without crossing the Simplified/Traditional script boundary. */
export function canonicalLocale(value: string): string {
	const name = value.trim().split(/[.@]/, 1)[0].replaceAll("_", "-");
	if (/^(?:C|POSIX|en)$/i.test(name)) return "en-US";
	const locale = new Intl.Locale(name);
	if (locale.language === "zh") return locale.maximize().script === "Hans" ? "zh-Hans" : "zh-Hant";
	return locale.baseName;
}

/** Unknown or malformed system locales are not a reason to prevent launch. */
export function resolveLocale(preference: string | undefined, system?: string): string {
	try {
		const tag =
			preference && preference !== "auto" ? preference : system || Intl.DateTimeFormat().resolvedOptions().locale;
		return canonicalLocale(tag);
	} catch {
		return "en-US";
	}
}

const PARAMETER = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;

/** Compare argument names, not their order or number of occurrences in the translation. */
export function messageSignature(message: string): string {
	return [...new Set(Array.from(message.matchAll(PARAMETER), match => match[1]))].sort().join(",");
}

export function formatMessage(text: string, values?: MessageValues): string {
	if (!values) return text;
	return text.replace(PARAMETER, (token, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : token));
}

/** UI language of this browser, independent from its collaboration host. */
export function browserLocale(): string {
	let setting: string | undefined;
	try {
		setting = globalThis.localStorage?.getItem("omp.language") ?? undefined;
	} catch {
		// Sandboxed exports may not have storage access.
	}
	return resolveLocale(setting, globalThis.navigator?.language || "en-US");
}

/** Render the original text for non-interactive consumers of a shared handler. */
export function englishMessages<C extends MessageCatalog>(catalog: C): Translate<C> {
	return (key, values) => formatMessage(catalog[key][0], values);
}

/** Browser clients apply the selected locale on page load. */
export function browserMessages<C extends MessageCatalog>(catalog: C, locale = browserLocale()): Translate<C> {
	const index = locale === "zh-Hans" ? 1 : 0;
	return (key, values) => {
		const entry = catalog[key];
		return formatMessage(entry[index] ?? entry[0], values);
	};
}
