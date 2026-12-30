import { errorMessage } from "@oh-my-pi/pi-utils";
import { clearPluginRootsAndCaches, resolveOrDefaultProjectRegistryPath } from "../discovery/helpers.js";
import type { ExtensionReloadResult } from "../extensibility/extensions/runner";
import type { MarketplaceManager } from "../extensibility/plugins/marketplace/manager";
import type { InteractiveModeContext } from "../modes/types";
import { setExtensionTerminalTitle } from "../utils/title-generator";
import { commandConsumed, parseSubcommand, usage } from "./helpers/parse";
import { clearThen, subcommands } from "./helpers/spec-handlers";
import { parseMarketplaceInstallArgs, parsePluginScopeArgs } from "./marketplace-install-parser";
import type { SlashCommandSpec } from "./types";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import resultCopy from "./builtin-marketplace.messages.json" with { type: "json" };

const tr = defineMessages(resultCopy);

// Lazy loaders: keep marketplace/plugin/MCP-controller modules off interactive-mode startup
// until the user actually invokes `/marketplace`, `/plugins`, or `/reload keep`.
async function loadMarketplaceHelper() {
	return await import("./helpers/marketplace-manager");
}
async function loadPluginManager() {
	return (await import("../extensibility/plugins")).PluginManager;
}

/** Refresh plugin discovery. Restart extension instances only when explicitly requested. */
export async function reloadTuiPluginState(
	ctx: InteractiveModeContext,
	restartExtensions = false,
): Promise<ExtensionReloadResult | null> {
	return ctx.session.reloadSources(restartExtensions, {
		beforeExtensionStart: () => setExtensionTerminalTitle(""),
		reconnectMcpServers: async () => {
			if (!ctx.mcpManager) return;
			const { MCPCommandController } = await import("../modes/controllers/mcp-command-controller");
			await new MCPCommandController(ctx).reloadServers();
		},
		refreshCommands: () => ctx.refreshSlashCommandState(),
	});
}

const QUICK_START = "/marketplace add anthropics/claude-plugins-official";

function marketplaceHelp(tui: boolean): string {
	return [
		tr("slashResult.market.helpTitle"),
		`  /marketplace                              ${tui ? tr("slashResult.market.helpBrowse") : tr("slashResult.market.helpConfigured")}`,
		tr("slashResult.market.helpAdd"),
		tr("slashResult.market.helpRemove"),
		tr("slashResult.market.helpUpdate"),
		tr("slashResult.market.helpList"),
		tr("slashResult.market.helpDiscover"),
		tr("slashResult.market.helpInstall"),
		tr("slashResult.market.helpUninstall"),
		tr("slashResult.market.helpInstalled"),
		tr("slashResult.market.helpUpgrade"),
		"",
		tr("slashResult.market.start"),
		`  ${QUICK_START}`,
		...(tui ? [tr("slashResult.market.open")] : []),
	].join("\n");
}

/** Where a `/marketplace` subcommand reports, and how its output differs between the TUI and ACP. */
interface MarketplaceIo {
	tui: boolean;
	output: (text: string) => Promise<void> | void;
	/** Reload plugin state after install, uninstall, or upgrade (ACP only). */
	reload?: (() => Promise<unknown>) | undefined;
}

/** Run one `/marketplace` subcommand; returns false when it was rejected (the reason is already reported). */
async function runMarketplaceVerb(
	verb: string,
	rest: string,
	mgr: MarketplaceManager,
	io: MarketplaceIo,
): Promise<boolean> {
	const { output } = io;
	const reject = async (text: string) => {
		await output(text);
		return false;
	};
	const listMarketplaces = async (short: boolean) => {
		const marketplaces = await mgr.listMarketplaces();
		const lines = marketplaces.map(m => `  ${m.name}  ${m.sourceUri}`).join("\n");
		if (short) {
			await output(
				marketplaces.length === 0
					? tr("slashResult.market.noneConfigured")
					: tr("slashResult.market.shortList", { lines }),
			);
		} else if (marketplaces.length > 0) {
			await output(tr("slashResult.market.list", { lines }));
		} else {
			const browse = io.tui ? tr("slashResult.market.browse") : tr("slashResult.market.discoverHint");
			await output(tr("slashResult.market.empty", { command: QUICK_START, browse }));
		}
		return true;
	};
	switch (verb) {
		case "add": {
			if (!rest) return reject(tr("slashResult.market.addUsage"));
			const entry = await mgr.addMarketplace(rest);
			await output(tr("slashResult.market.added", { name: entry.name }));
			return true;
		}
		case "remove":
		case "rm":
			if (!rest) return reject(tr("slashResult.market.removeUsage"));
			await mgr.removeMarketplace(rest);
			await output(tr("slashResult.market.removed", { rest }));
			return true;
		case "update":
			if (rest) {
				await mgr.updateMarketplace(rest);
				await output(tr("slashResult.market.updated", { rest }));
			} else {
				await output(tr("slashResult.market.updatedAll", { count: (await mgr.updateAllMarketplaces()).length }));
			}
			return true;
		case "discover": {
			const plugins = await mgr.listAvailablePlugins(rest || undefined);
			if (plugins.length === 0) {
				const marketplaces = await mgr.listMarketplaces();
				await output(
					marketplaces.length === 0
						? tr("slashResult.market.suggest", { command: QUICK_START })
						: tr("slashResult.market.noPlugins"),
				);
				return true;
			}
			const lines = [tr("slashResult.market.available")];
			for (const plugin of plugins) {
				const name = `${plugin.name}${plugin.version ? `@${plugin.version}` : ""}`;
				if (io.tui) lines.push(`  ${name}${plugin.description ? ` - ${plugin.description}` : ""}`);
				else {
					lines.push(`  - ${name}`);
					if (plugin.description) lines.push(`      ${plugin.description}`);
				}
			}
			await output(lines.join("\n"));
			return true;
		}
		case "install": {
			const parsed = parseMarketplaceInstallArgs(rest, true);
			if ("error" in parsed) return reject(parsed.error);
			const atIndex = parsed.installSpec.lastIndexOf("@");
			const pluginName = parsed.installSpec.slice(0, atIndex);
			const marketplace = parsed.installSpec.slice(atIndex + 1);
			await mgr.installPlugin(pluginName, marketplace, { force: parsed.force, scope: parsed.scope });
			await io.reload?.();
			await output(tr("slashResult.market.installed", { pluginName, marketplace }));
			return true;
		}
		case "uninstall": {
			const parsed = parsePluginScopeArgs(rest, tr("slashResult.market.uninstallUsage"), true);
			if ("error" in parsed) return reject(parsed.error);
			await mgr.uninstallPlugin(parsed.pluginId, parsed.scope);
			await io.reload?.();
			await output(tr("slashResult.market.uninstalled", { id: parsed.pluginId }));
			return true;
		}
		case "installed": {
			const installed = await mgr.listInstalledPlugins();
			const lines = installed.map(
				p =>
					`  ${p.id} [${p.scope}]${p.shadowedBy ? tr("slashResult.plugins.shadowed") : ""} (${tr("slashResult.market.entry", { count: p.entries.length })})`,
			);
			await output(
				installed.length === 0
					? tr("slashResult.market.notInstalled")
					: tr("slashResult.market.installedList", { lines: lines.join("\n") }),
			);
			return true;
		}
		case "upgrade": {
			if (rest) {
				const parsed = parsePluginScopeArgs(rest, tr("slashResult.market.upgradeUsage"), true);
				if ("error" in parsed) return reject(parsed.error);
				const result = await mgr.upgradePlugin(parsed.pluginId, parsed.scope);
				await io.reload?.();
				await output(tr("slashResult.market.upgraded", { id: parsed.pluginId, version: result.version }));
				return true;
			}
			const results = await mgr.upgradeAllPlugins();
			if (results.length === 0) {
				await output(tr("slashResult.market.current"));
				return true;
			}
			await io.reload?.();
			const lines = results.map(r => `  ${r.pluginId}: ${r.from} -> ${r.to}`);
			await output(tr("slashResult.market.upgradedAll", { count: results.length, lines: lines.join("\n") }));
			return true;
		}
		case "help":
			await output(marketplaceHelp(io.tui));
			return true;
		case "list":
			return listMarketplaces(!io.tui);
		case "":
			return listMarketplaces(false);
		default:
			// The TUI lists marketplaces for anything it does not recognize.
			if (io.tui) return listMarketplaces(false);
			return reject(tr("slashResult.market.unknownVerb", { verb }));
	}
}

export const BUILTIN_MARKETPLACE_SLASH_COMMANDS: ReadonlyArray<SlashCommandSpec> = [
	{
		name: "marketplace",
		icon: "cart",
		description: "Manage marketplace plugin sources and installed plugins",
		acpDescription: "Manage plugins from marketplaces",
		acpInputHint: "<subcommand>",
		subcommands: subcommands({
			add: ["Add a marketplace source", "<source>"],
			remove: ["Remove a marketplace source", "<name>"],
			update: ["Update marketplace catalog(s)", "[name]"],
			list: "List configured marketplaces",
			discover: ["Browse available plugins", "[marketplace]"],
			install: ["Install a plugin (interactive browser if no args)", "[--force] [name@marketplace]"],
			uninstall: ["Uninstall a plugin (selector if no args)", "[name@marketplace]"],
			installed: "List installed marketplace plugins",
			upgrade: ["Upgrade outdated plugins", "[name@marketplace]"],
			help: "Show usage guide",
		}),
		allowArgs: true,
		handle: async (command, runtime) => {
			const { verb, rest } = parseSubcommand(command.args);
			if (verb === "help") {
				await runtime.output(marketplaceHelp(false));
				return;
			}
			if ((verb === "install" || verb === "uninstall") && !rest) {
				return usage(tr("slashResult.market.picker"), runtime);
			}
			try {
				const { createMarketplaceManager } = await loadMarketplaceHelper();
				const io: MarketplaceIo = {
					tui: false,
					output: text => runtime.output(text),
					reload: () => runtime.reloadPlugins?.(),
				};
				const ok = await runMarketplaceVerb(verb, rest, await createMarketplaceManager(runtime), io);
				if (!ok) return commandConsumed({ failed: true });
			} catch (err) {
				return usage(tr("slashResult.market.error", { error: errorMessage(err) }), runtime);
			}
		},
		handleTui: clearThen(async (ctx, command) => {
			const [verb = "", ...restTokens] = command.args.trim().split(/\s+/);
			const rest = restTokens.join(" ").trim();
			// Bare /marketplace or /marketplace install → interactive browser.
			if (!verb || (verb === "install" && !rest)) {
				try {
					await ctx.showPluginSelector("install");
				} catch (err) {
					ctx.showStatus(tr("slashResult.market.error", { error: errorMessage(err) }));
				}
				return;
			}
			const {
				getInstalledPluginsRegistryPath,
				getMarketplacesCacheDir,
				getMarketplacesRegistryPath,
				getPluginsCacheDir,
				MarketplaceManager,
			} = await import("../extensibility/plugins/marketplace");
			const mgr = new MarketplaceManager({
				marketplacesRegistryPath: getMarketplacesRegistryPath(),
				installedRegistryPath: getInstalledPluginsRegistryPath(),
				projectInstalledRegistryPath: await resolveOrDefaultProjectRegistryPath(ctx.sessionManager.getCwd()),
				marketplacesCacheDir: getMarketplacesCacheDir(),
				pluginsCacheDir: getPluginsCacheDir(),
				clearPluginRootsCache: clearPluginRootsAndCaches,
			});
			try {
				if (verb === "uninstall" && !rest) await ctx.showPluginSelector("uninstall");
				else await runMarketplaceVerb(verb, rest, mgr, { tui: true, output: text => ctx.showStatus(text) });
			} catch (err) {
				ctx.showStatus(tr("slashResult.market.error", { error: errorMessage(err) }));
			}
		}),
	},
	{
		name: "plugins",
		aliases: ["plugin"],
		icon: "package",
		description: "View and manage installed plugins",
		acpDescription: "Manage plugins",
		acpInputHint: "[list|enable|disable]",
		subcommands: subcommands({
			list: "List all installed plugins (npm + marketplace)",
			enable: ["Enable an installed plugin", "<plugin>"],
			disable: ["Disable an installed plugin", "<plugin>"],
		}),
		allowArgs: true,
		handle: async (command, runtime) => {
			const { verb, rest } = parseSubcommand(command.args);
			try {
				const [{ createMarketplaceManager }, PluginManager] = await Promise.all([
					loadMarketplaceHelper(),
					loadPluginManager(),
				]);
				if (verb === "enable" || verb === "disable") {
					const parsed = parsePluginScopeArgs(rest, tr("slashResult.plugins.syntax", { verb }), true);
					if ("error" in parsed) return usage(parsed.error, runtime);
					const { setInstalledPluginEnabled } = await import("../extensibility/plugins/toggle");
					const marketplace = await createMarketplaceManager(runtime);
					const marketplaceIds = new Set((await marketplace.listInstalledPlugins()).map(plugin => plugin.id));
					await setInstalledPluginEnabled(parsed.pluginId, {
						enabled: verb === "enable",
						scope: parsed.scope,
						marketplaceIds,
						marketplace,
						npm: new PluginManager(),
					});
					await runtime.reloadPlugins();
					await runtime.output(
						tr("slashResult.plugins.toggle", {
							state:
								verb === "enable"
									? tr("slashResult.plugins.enabledState")
									: tr("slashResult.plugins.disabledState"),
							id: parsed.pluginId,
						}),
					);
					return;
				}
				// Default: list
				const lines: string[] = [];
				const npmPlugins = await new PluginManager().list();
				if (npmPlugins.length > 0) {
					lines.push(tr("slashResult.plugins.npm"));
					for (const plugin of npmPlugins) {
						lines.push(
							`  ${plugin.name}@${plugin.version}${plugin.enabled === false ? tr("slashResult.plugins.disabled") : ""}`,
						);
					}
				}
				const marketplacePlugins = await (await createMarketplaceManager(runtime)).listInstalledPlugins();
				if (marketplacePlugins.length > 0) {
					if (lines.length > 0) lines.push("");
					lines.push(tr("slashResult.plugins.market"));
					for (const plugin of marketplacePlugins) {
						const entry = plugin.entries[0];
						const status = entry?.enabled === false ? tr("slashResult.plugins.disabled") : "";
						const shadowed = plugin.shadowedBy ? tr("slashResult.plugins.shadowed") : "";
						lines.push(`  ${plugin.id} v${entry?.version ?? "?"}${status} [${plugin.scope}]${shadowed}`);
					}
				}
				if (lines.length === 0) await runtime.output(tr("slashResult.plugins.empty"));
				else if (runtime.report) runtime.report(tr("slashResult.plugins.title"), lines.join("\n"));
				else await runtime.output(lines.join("\n"));
			} catch (err) {
				return usage(tr("slashResult.plugins.error", { error: errorMessage(err) }), runtime);
			}
		},
	},
];
