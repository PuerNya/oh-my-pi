import { signal } from "@oh-my-pi/pi-tui/reactive";
import {
	defineMessages,
	languageScope,
	type LanguageScope,
	type LocaleSnapshot,
	translate,
	uiLocale,
	withLocale,
} from "@oh-my-pi/pi-utils/i18n";
import { errorMessage } from "@oh-my-pi/pi-utils/type-guards";
import type { Settings } from "../config/settings";
import { cfgDisplayLanguage } from "../modes/settings";
import type { InteractiveModeContext } from "../modes/types";
import { effectiveLocale, loadLanguage, normalizeLanguage } from "./loader";
import copy from "./language.messages.json" with { type: "json" };

export const languageText = defineMessages(copy);
/** A standalone SDK session without a language preference keeps the English API default. */
export async function sdkLanguage(settings: Settings, language?: string): Promise<LanguageScope> {
	const active = languageScope();
	if (language === undefined && active) return active;
	const preference =
		language ??
		(cfgDisplayLanguage.envValue() ||
			(settings.isConfigured(cfgDisplayLanguage) ? cfgDisplayLanguage.get(settings) : "en-US"));
	return { current: await loadLanguage(preference, settings.getAgentDir()), override: language };
}

/** Only the latest load may publish a snapshot. A failed reload leaves the previous one intact. */
const pending = new WeakMap<LanguageScope, { locale: string; done: Promise<void> }>();
export async function refreshLanguage(settings: Settings, force = false, scope = languageScope()): Promise<void> {
	if (!scope) return;
	const locale = effectiveLocale(scope.override ?? cfgDisplayLanguage.get(settings));
	const previous = pending.get(scope);
	if (!force && previous?.locale === locale) return previous.done;
	if (!force && scope.current.locale === locale) {
		pending.delete(scope);
		return;
	}
	const publish = (next: LocaleSnapshot) => {
		if (pending.get(scope) !== request) return;
		if (force && scope.current.messages && !next.messages) throw new Error(`Missing ${locale} language pack`);
		scope.current = next;
		if (scope.changed) withLocale(scope, scope.changed);
	};
	const request = { locale, done: loadLanguage(locale, settings.getAgentDir()).then(publish) };
	pending.set(scope, request);
	try {
		await request.done;
	} finally {
		if (pending.get(scope) === request) pending.delete(scope);
	}
}

/** A live UI owns its revision and listener; SDK and protocol callers need neither. */
export function bindLanguage(settings: Settings, redraw: () => void, warn: (message: string) => void): () => void {
	const scope = languageScope();
	if (!scope) return () => {};
	const revision = signal(0);
	scope.track = revision;
	scope.changed = () => {
		revision.set(revision.peek() + 1);
		redraw();
	};
	const stop = cfgDisplayLanguage.listen(settings, async () => {
		try {
			await refreshLanguage(settings, false, scope);
		} catch (error) {
			withLocale(scope, () => warn(languageText("language.failed", { error: errorMessage(error) })));
		}
	});
	return () => {
		stop();
		pending.delete(scope);
		delete scope.track;
		delete scope.changed;
	};
}

/** Wait for the refresh before advancing the wizard or reporting success. */
export async function saveLanguage(settings: Settings, value: string): Promise<void> {
	const preference = normalizeLanguage(value);
	if (
		!["auto", "en-US", "zh-Hans"].includes(preference) &&
		!(await loadLanguage(preference, settings.getAgentDir())).messages
	) {
		throw new Error(languageText("language.unavailable", { locale: preference }));
	}
	cfgDisplayLanguage.set(settings, preference);
	await Promise.all([settings.flush(), refreshLanguage(settings)]);
}

export async function languageCommand(ctx: InteractiveModeContext, args: string): Promise<void> {
	const value = args.trim();
	if (!value) {
		ctx.showStatus(languageText("language.current", { locale: uiLocale() }));
		return;
	}
	try {
		if (value === "reload") {
			await refreshLanguage(ctx.settings, true);
			ctx.showStatus(languageText("language.reloaded", { locale: uiLocale() }));
			return;
		}
		await saveLanguage(ctx.settings, value);
		const source = languageScope()?.override ? "--lang" : cfgDisplayLanguage.envValue() ? "OMP_LANG" : undefined;
		ctx.showStatus(
			source
				? languageText("language.overridden", { saved: value, source, locale: uiLocale() })
				: languageText("language.selected", { locale: uiLocale() }),
		);
	} catch (error) {
		ctx.showError(languageText("language.failed", { error: errorMessage(error) }));
	}
}

/** Capture the host even for extension callbacks dispatched outside its async context. */
export function extensionLanguage() {
	const host = languageScope();
	return {
		get locale() {
			return host?.current.locale ?? "en-US";
		},
		translate(key: string, english: string, values?: Readonly<Record<string, string | number>>) {
			return withLocale(host ?? "en-US", () => translate(`extensions.${key}`, english, undefined, values));
		},
	};
}
