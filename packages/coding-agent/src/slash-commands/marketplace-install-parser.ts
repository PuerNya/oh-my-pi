import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { englishMessages } from "@oh-my-pi/pi-utils/locale";
import resultCopy from "./marketplace-install-parser.messages.json" with { type: "json" };

const tr = defineMessages(resultCopy);
const english = englishMessages(resultCopy);

export interface MarketplaceInstallArgs {
	force: boolean;
	scope: "user" | "project";
	installSpec: string;
}

/**
 * Parse the argument string following `/marketplace install`.
 *
 * Returns either the parsed args or an `{ error }` object whose message is
 * suitable for direct display to the user via `ctx.showStatus`.
 *
 * Accepted flags (any order):
 *   --force                 Force-reinstall even if already installed
 *   --scope user|project    Installation scope (default: user)
 *
 * Exactly one positional argument is required: `name@marketplace`.
 */
export function parseMarketplaceInstallArgs(rest: string, tui = false): MarketplaceInstallArgs | { error: string } {
	const say = tui ? tr : english;
	const usageHint = say("slashResult.market.installUsage");
	const tokens = rest.split(/\s+/).filter(Boolean);
	let force = false;
	let scope: "user" | "project" = "user";
	let installSpec = "";

	for (let i = 0; i < tokens.length; i++) {
		if (tokens[i] === "--force") {
			force = true;
		} else if (tokens[i] === "--scope" && i + 1 < tokens.length && !tokens[i + 1].startsWith("-")) {
			const s = tokens[++i];
			if (s === "user" || s === "project") {
				scope = s;
			} else {
				return { error: say("slashResult.market.scopeValue", { s }) };
			}
		} else if (tokens[i] === "--scope") {
			// --scope with no value, or next token is another flag
			return { error: say("slashResult.market.scopeRequired") };
		} else if (tokens[i].startsWith("-")) {
			return { error: say("slashResult.market.flag", { token: tokens[i], usageHint }) };
		} else {
			if (installSpec) {
				return { error: say("slashResult.market.extra", { token: tokens[i], usageHint }) };
			}
			installSpec = tokens[i];
		}
	}

	if (!installSpec.includes("@")) {
		return { error: usageHint };
	}

	return { force, scope, installSpec };
}

// ── Shared scope+id parser for uninstall / upgrade / enable / disable ───────

export interface PluginScopeArgs {
	pluginId: string;
	scope?: "user" | "project";
}

/**
 * Parse `[--scope user|project] <plugin>` for commands that accept one plugin ID.
 * Scope applies to marketplace installs; npm plugin toggles are global.
 *
 * Returns parsed args or `{ error }` ready for `ctx.showStatus`.
 */
export function parsePluginScopeArgs(
	rest: string,
	usageHint: string,
	tui = false,
): PluginScopeArgs | { error: string } {
	const say = tui ? tr : english;
	const tokens = rest.split(/\s+/).filter(Boolean);
	let scope: "user" | "project" | undefined;
	let pluginId = "";

	for (let i = 0; i < tokens.length; i++) {
		if (tokens[i] === "--scope" && i + 1 < tokens.length && !tokens[i + 1].startsWith("-")) {
			const s = tokens[++i];
			if (s === "user" || s === "project") {
				scope = s;
			} else {
				return { error: say("slashResult.market.scopeValue", { s }) };
			}
		} else if (tokens[i] === "--scope") {
			return { error: say("slashResult.market.scopeRequired") };
		} else if (tokens[i].startsWith("-")) {
			return { error: say("slashResult.market.flag", { token: tokens[i], usageHint }) };
		} else if (pluginId) {
			return { error: say("slashResult.market.extra", { token: tokens[i], usageHint }) };
		} else {
			pluginId = tokens[i];
		}
	}

	if (!pluginId) {
		return { error: usageHint };
	}

	return { pluginId, scope };
}
