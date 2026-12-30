import { SETTING_TABS, type SettingsDisplayEntry, type SettingsHost } from "./settings-defs";
import { localizeSettingUi } from "../i18n/settings";
import { isSettingsInitialized, Settings, settings } from "./settings";
import { orderedSettings } from "./all-settings";
import { acknowledgeDefaultIfTracked } from "../modes/default-changes";
import { type AnySetting, lookup } from "./registry";
import { cfgPlanAutosave, cfgPlanEnabled } from "../plan-mode/settings";
import {
	cfgDefaultThinkingLevel,
	cfgRetryUsageAwareFallback,
	normalizeProviderMaxInFlightRequests,
	validateProviderMaxInFlightRequests,
} from "../session/settings";
import { cfgAutolearnEnabled } from "../autolearn/settings";
import { cfgMemoryBackend } from "../memory-backend/settings";
import { cfgComposerPredictions, cfgDisplayUsageEnabled, cfgTuiVimMode, usageItems } from "../modes/settings";
import { showsUsage } from "../modes/view-model/overlays/usage-row";
import { cfgAdvisorEnabled } from "../advisor/settings";
import { cfgContextFilesExtra } from "../session/context-settings";
import { cfgTaskPerCallModelAllow } from "../task/settings";
import { cfgToolsRestrictedFolders } from "../tools/settings";
import { cfgAuthUnpausedProviders } from "./model-settings";
import { cfgSpotlightExperimentEnabled } from "../spotlight/settings";
import { cfgLspLocalBinaries, cfgLspProjectConfig, cfgLspWorkspaceDiagnostics } from "../lsp/settings";
import { cfgToolsTextToolCalls } from "../session/context-settings";
import { nativeRendering } from "@oh-my-pi/pi-tui";
import { terminalCapabilities } from "@oh-my-pi/pi-tui/driver/session";
import { defineMessages, languageScope, type LocaleSnapshot } from "@oh-my-pi/pi-utils/i18n";
import copy from "./settings-ui.messages.json" with { type: "json" };
const t = defineMessages(copy);

/** Condition over the global settings; hidden (false) until they are initialized. */
function whenSettings(test: (settings: Settings) => boolean): () => boolean {
	return () => isSettingsInitialized() && test(Settings.instance);
}

const CONDITIONS: Record<string, () => boolean> = {
	macOS: () => process.platform === "darwin",
	hasImageProtocol: () => terminalCapabilities().images !== null,
	nativeRendering: () => nativeRendering(),
	advisorEnabled: whenSettings(s => cfgAdvisorEnabled.get(s) === true),
	vimModeEnabled: whenSettings(s => cfgTuiVimMode.get(s) === true),
	composerPredictionsEnabled: whenSettings(s => cfgComposerPredictions.get(s) === true),
	usageLinesShown: whenSettings(s => cfgDisplayUsageEnabled.get(s) === true),
	requestUsageShown: whenSettings(s => showsUsage(usageItems(s), "request")),
	hindsightActive: whenSettings(s => cfgMemoryBackend.get(s) === "hindsight"),
	mnemopiActive: whenSettings(s => cfgMemoryBackend.get(s) === "mnemopi"),
	autolearnActive: whenSettings(s => cfgAutolearnEnabled.get(s) === true),
	autoThinkingActive: whenSettings(s => cfgDefaultThinkingLevel.get(s) === "auto"),
	usageAwareFallbackEnabled: whenSettings(s => cfgRetryUsageAwareFallback.get(s) === true),
	planModeEnabled: whenSettings(s => cfgPlanEnabled.get(s)),
	planAutosaveEnabled: whenSettings(s => cfgPlanEnabled.get(s) && cfgPlanAutosave.get(s)),
	// These editors write the global layer; hide them so a project-supplied list is never promoted to global.
	contextFilesExtraNotProject: whenSettings(s => cfgContextFilesExtra.provenance(s) !== "project"),
	restrictedFoldersNotProject: whenSettings(s => cfgToolsRestrictedFolders.provenance(s) !== "project"),
	perCallModelAllowNotProject: whenSettings(s => cfgTaskPerCallModelAllow.provenance(s) !== "project"),
	unpausedProvidersNotProject: whenSettings(s => cfgAuthUnpausedProviders.provenance(s) !== "project"),
	textToolCallsNotProject: whenSettings(s => cfgToolsTextToolCalls.provenance(s) !== "project"),
	lspProjectConfigNotProject: whenSettings(s => cfgLspProjectConfig.provenance(s) !== "project"),
	lspLocalBinariesNotProject: whenSettings(s => cfgLspLocalBinaries.provenance(s) !== "project"),
	lspWorkspaceDiagnosticsNotProject: whenSettings(s => cfgLspWorkspaceDiagnostics.provenance(s) !== "project"),
	// Off, nothing calls Spotlight, so the panel does not show it as a choice either.
	spotlightEnabled: whenSettings(s => cfgSpotlightExperimentEnabled.get(s)),
};

/** Resolves a {@link SubmenuOption.condition} name; an unknown name holds. */
function optionCondition(name: string): boolean {
	return CONDITIONS[name]?.() ?? true;
}

/** Description suffix telling the panel user that an environment variable is in play. */
function envNote(setting: AnySetting): string {
	if (!setting.envName || setting.envValue() === undefined) return "";
	return setting.envFallback
		? t("panel.env.fallback", { name: setting.envName })
		: t("panel.env.override", { name: setting.envName });
}

function displayEntries(locales: readonly string[]): SettingsDisplayEntry[] {
	const entries: SettingsDisplayEntry[] = [];
	for (const tab of SETTING_TABS) {
		for (const setting of orderedSettings()) {
			const ui = setting.ui;
			if (ui?.tab !== tab) continue;
			const note = envNote(setting);
			const localized = localizeSettingUi(setting.id, ui);
			if (
				setting.id === "display.language" &&
				localized.options &&
				localized.options !== "runtime" &&
				locales.length
			) {
				localized.options = [...localized.options, ...locales.map(value => ({ value, label: value }))];
			}
			entries.push({
				path: setting.id,
				sourceUi: ui,
				type: setting.type,
				defaultValue: setting.default,
				ui: note ? { ...localized, description: `${localized.description}${note}` } : localized,
				enumValues: setting.enumValues,
				credential: setting.isCredential,
				condition: ui.condition ? CONDITIONS[ui.condition] : undefined,
				optionCondition,
			});
		}
	}
	return entries;
}

/** Show editable layers, never environment credentials. Keep one definition cache per language revision. */
export function createSettingsHost(locales: readonly string[] = []): SettingsHost {
	let snapshot: LocaleSnapshot | undefined;
	let entries: SettingsDisplayEntry[] | undefined;
	const resolve = (path: string): AnySetting => {
		const setting = lookup(path);
		if (!setting) throw new Error(t("panel.unknown", { path }));
		return setting;
	};
	return {
		get entries() {
			const scope = languageScope();
			scope?.track?.();
			if (!entries || snapshot !== scope?.current) {
				snapshot = scope?.current;
				entries = displayEntries(locales);
			}
			return entries;
		},
		get: path => lookup(path)?.layered(settings),
		set: (path, value) => {
			const setting = resolve(path);
			setting.set(settings, value);
			// A session override (e.g. `/extended-context`) would otherwise shadow the saved value.
			setting.clearOverride(settings);
			void acknowledgeDefaultIfTracked(settings, setting);
		},
		unset: path => {
			const setting = resolve(path);
			setting.unset(settings);
			setting.clearOverride(settings);
		},
		normalizeProviderLimits: normalizeProviderMaxInFlightRequests,
		validateProviderLimits: validateProviderMaxInFlightRequests,
	};
}
