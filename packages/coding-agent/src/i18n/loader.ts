import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAgentDir, MAIN_CONFIG_FILENAMES } from "@oh-my-pi/pi-utils/dirs";
import { isEnoent } from "@oh-my-pi/pi-utils/fs-error";
import { type LanguageScope, type LocaleSnapshot, protectedMessage } from "@oh-my-pi/pi-utils/i18n";
import { canonicalLocale, resolveLocale } from "@oh-my-pi/pi-utils/locale";
import { isRecord } from "@oh-my-pi/pi-utils/type-guards";
import { systemLanguage } from "./system-language";

/** A pack selector is a language tag, never a path or a POSIX codeset. */
export function normalizeLanguage(value: string): string {
	if (value === "auto") return value;
	if (!/^[a-zA-Z]{2,8}(?:[-_][a-zA-Z0-9]{1,8})*$/.test(value)) throw new Error("Invalid interface language tag");
	return canonicalLocale(value);
}

/** Root help runs before settings, extensions, native addons or a database can be opened. */
async function savedLanguage(dir: string): Promise<string | undefined> {
	for (const file of MAIN_CONFIG_FILENAMES) {
		try {
			const config = Bun.YAML.parse(await Bun.file(path.join(dir, file)).text());
			if (!isRecord(config)) return;
			const value = isRecord(config.display) ? config.display.language : config["display.language"];
			return typeof value === "string" ? value : undefined;
		} catch (error) {
			if (isEnoent(error)) continue;
			// The settings loader owns configuration diagnostics. Help still works with a broken config.
			return;
		}
	}
}

/** List only selectable filenames. Read the selected pack when it is actually needed. */
export async function installedLanguages(dir: string): Promise<string[]> {
	const locales: string[] = [];
	try {
		for (const entry of await fs.readdir(path.join(dir, "locales"), { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
			const name = entry.name.slice(0, -5);
			if (name === "auto" || name === "en-US" || name === "zh-Hans") continue;
			try {
				if (normalizeLanguage(name) === name) locales.push(name);
			} catch {
				/* Unrelated JSON files aren't language options. */
			}
		}
	} catch (error) {
		if (!isEnoent(error)) throw error;
	}
	return locales.sort();
}

/** JSON.parse alone silently discards duplicate translations. Pack messages and source catalogs are flat. */
export function parseCatalogJson(source: string): Record<string, unknown> {
	const data: unknown = JSON.parse(source);
	if (!isRecord(data)) throw new Error("Expected a message catalog");
	const keys = new Set<string>();
	for (const match of source.matchAll(/("(?:[^"\\]|\\.)*")\s*(:?)/g)) {
		if (!match[2]) continue;
		const key: string = JSON.parse(match[1]);
		if (keys.has(key)) throw new Error("Duplicate language key");
		keys.add(key);
	}
	return data;
}

export function parseLanguagePack(data: unknown, locale: string): ReadonlyMap<string, string> {
	if (
		!isRecord(data) ||
		data.schemaVersion !== 1 ||
		typeof data.locale !== "string" ||
		normalizeLanguage(data.locale) !== locale ||
		!isRecord(data.messages) ||
		(data.name !== undefined && typeof data.name !== "string")
	) {
		throw new Error(`Invalid ${locale} language pack (expected schemaVersion 1, locale and messages)`);
	}
	const messages = new Map<string, string>();
	for (const [key, text] of Object.entries(data.messages)) {
		if (
			!key ||
			typeof text !== "string" ||
			!text.trim() ||
			/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text.replaceAll("\n", "").replaceAll("\t", ""))
		)
			throw new Error(`Invalid message in ${locale} language pack`);
		if (!protectedMessage(key)) messages.set(key, text);
	}
	return messages;
}

export function effectiveLocale(preference: string): string {
	return resolveLocale(preference, !preference || preference === "auto" ? systemLanguage() : undefined);
}

/** Apply the base pack first so a regional pack can override individual entries. */
export async function loadLanguage(preference: string, dir = getAgentDir()): Promise<LocaleSnapshot> {
	const locale = effectiveLocale(preference);
	const base = new Intl.Locale(locale).language;
	const names = base === locale || base === "zh" || base === "en" ? [locale] : [base, locale];
	let messages: Map<string, string> | undefined;
	for (const name of names) {
		const file = path.join(dir, "locales", `${name}.json`);
		try {
			const stat = await fs.lstat(file);
			if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
				throw new Error("Expected a regular language file of at most 4 MiB");
			const entries = parseLanguagePack(parseCatalogJson(await Bun.file(file).text()), name);
			messages ??= new Map();
			for (const [key, text] of entries) messages.set(key, text);
		} catch (error) {
			if (!isEnoent(error)) throw new Error(`Cannot load ${name} language pack`, { cause: error });
		}
	}
	return { locale, messages };
}

export async function invocationLanguage(override?: string, dir = getAgentDir()): Promise<LanguageScope> {
	const value = override ?? (process.env.OMP_LANG?.trim() || (await savedLanguage(dir)) || "auto");
	try {
		return { current: await loadLanguage(value, dir), override };
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}; using built-in translations.\n`);
		return { current: { locale: effectiveLocale(value) }, override };
	}
}
