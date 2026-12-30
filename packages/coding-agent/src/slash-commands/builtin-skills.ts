import { errorMessage } from "@oh-my-pi/pi-utils";
import {
	deleteManagedSkill,
	getManagedSkillsDir,
	listManagedSkills,
	type ManagedSkillEntry,
} from "../autolearn/managed-skills";
import { subcommands } from "./helpers/spec-handlers";
import type { InteractiveModeContext } from "../modes/types";
import { SkillshareClient } from "../skillshare/client";
import {
	formatInstalledSkills,
	formatScriptApproval,
	formatSkillChanges,
	formatSkillSearch,
	installSkillPackages,
	listInstalledSkills,
	type SkillChange,
	type SkillInstallHooks,
	updateSkillPackages,
} from "../skillshare/installer";
import { shortenPath } from "../utils/render-utils";
import { clearSubmittedText } from "./helpers/draft";
import { parseSubcommand } from "./helpers/parse";
import type { SlashCommandSpec } from "./types";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import resultCopy from "./builtin-skills.messages.json" with { type: "json" };

const tr = defineMessages(resultCopy);

function skillUsage(): string {
	return [
		tr("slashResult.skills.helpRegistry"),
		tr("slashResult.skills.helpSearch"),
		tr("slashResult.skills.helpInstall"),
		tr("slashResult.skills.helpInstalled"),
		tr("slashResult.skills.helpUpdate"),
		"",
		tr("slashResult.skills.helpLearned"),
		tr("slashResult.skills.helpReview"),
		tr("slashResult.skills.helpForget"),
	].join("\n");
}

/** Render the `/skills learned` review listing: each managed skill with its provenance. */
function formatManagedSkills(entries: readonly ManagedSkillEntry[]): string {
	const root = shortenPath(getManagedSkillsDir());
	if (entries.length === 0) return tr("slashResult.skills.none", { root });
	const lines = [tr("slashResult.skills.learned", { root })];
	for (const entry of entries) {
		lines.push(`  ${entry.name} — ${entry.description || tr("slashResult.skills.noDescription")}`);
		const provenance = entry.provenance;
		if (!provenance) {
			lines.push(tr("slashResult.skills.noSource"));
			continue;
		}
		const details = [
			tr("slashResult.skills.updated", { date: provenance.updated.slice(0, 10), generator: provenance.generator }),
		];
		if (provenance.created) details.push(tr("slashResult.skills.created", { date: provenance.created.slice(0, 10) }));
		details.push(
			provenance.sessions.length === 1
				? tr("slashResult.skills.sessionCountOne", { count: provenance.sessions.length })
				: tr("slashResult.skills.sessionCount", { count: provenance.sessions.length }),
		);
		lines.push(`    ${details.join(" · ")}`);
		if (provenance.projects.length > 0) {
			lines.push(
				tr("slashResult.skills.projects", {
					projects: provenance.projects.map(project => shortenPath(project)).join(", "),
				}),
			);
		}
		const latestSession = provenance.sessions.at(-1);
		if (latestSession) lines.push(tr("slashResult.skills.latest", { session: latestSession }));
	}
	return lines.join("\n");
}

/** Split `<name…> [--global|-g]`; unknown flags are errors. */
function parseTargets(rest: string): { names: string[]; global: boolean } | { error: string } {
	const names: string[] = [];
	let global = false;
	for (const token of rest.split(/\s+/)) {
		if (!token) continue;
		if (token === "--global" || token === "-g") global = true;
		else if (token.startsWith("-"))
			return { error: tr("slashResult.skills.unknownOption", { token, usage: skillUsage() }) };
		else names.push(token);
	}
	return { names, global };
}

async function withClient<T>(run: (client: SkillshareClient) => Promise<T>): Promise<T> {
	const client = await SkillshareClient.create();
	try {
		return await run(client);
	} finally {
		client.close();
	}
}

function tuiHooks(ctx: InteractiveModeContext): SkillInstallHooks {
	return {
		warn: message => ctx.showWarning(message),
		confirmScripts: request =>
			ctx.showHookConfirm(tr("security.slashResult.skills.scripts"), formatScriptApproval(request, true)),
	};
}

async function reportChanges(ctx: InteractiveModeContext, changes: SkillChange[]): Promise<void> {
	if (changes.length === 0) {
		ctx.showStatus(tr("slashResult.skills.current"));
		return;
	}
	await ctx.refreshSkillState();
	ctx.showStatus(formatSkillChanges(changes, undefined, true));
}

export const BUILTIN_SKILLS_SLASH_COMMANDS: ReadonlyArray<SlashCommandSpec> = [
	{
		name: "skills",
		icon: "skill",
		description: "Search, install, and update registry skills; review learned skills",
		subcommands: subcommands({
			search: ["Search the skill registry", "<query>"],
			install: ["Install registry skills", "<@scope/name[@range]>… [--global]"],
			installed: "List installed registry skills",
			update: ["Update registry skills within their ranges", "[@scope/name…] [--global]"],
			learned: "Review learned (auto-learn) skills and their provenance",
			forget: ["Delete a learned skill", "<name>"],
		}),
		allowArgs: true,
		handleTui: async (command, runtime) => {
			const { ctx } = runtime;
			clearSubmittedText(runtime);
			const { verb, rest } = parseSubcommand(command.args);
			const cwd = ctx.sessionManager.getCwd();
			try {
				switch (verb) {
					case "search": {
						if (!rest) {
							ctx.showError(tr("slashResult.skills.searchUsage"));
							return;
						}
						const response = await withClient(client => client.search(rest));
						ctx.showStatus(formatSkillSearch(response, undefined, true));
						return;
					}
					case "install": {
						const targets = parseTargets(rest);
						if ("error" in targets) {
							ctx.showError(targets.error);
							return;
						}
						if (targets.names.length === 0) {
							ctx.showError(tr("slashResult.skills.installUsage"));
							return;
						}
						ctx.showStatus(tr("slashResult.skills.installing", { names: targets.names.join(", ") }), {
							dim: true,
						});
						const changes = await withClient(client =>
							installSkillPackages(
								client,
								{ specs: targets.names, global: targets.global, yes: false, cwd },
								tuiHooks(ctx),
							),
						);
						await reportChanges(ctx, changes);
						return;
					}
					case "installed": {
						ctx.showStatus(formatInstalledSkills(await listInstalledSkills(cwd), undefined, true));
						return;
					}
					case "update": {
						const targets = parseTargets(rest);
						if ("error" in targets) {
							ctx.showError(targets.error);
							return;
						}
						ctx.showStatus(tr("slashResult.skills.checking"), { dim: true });
						const changes = await withClient(client =>
							updateSkillPackages(client, { names: targets.names, global: targets.global, cwd }, tuiHooks(ctx)),
						);
						await reportChanges(ctx, changes);
						return;
					}
					case "learned": {
						ctx.showStatus(formatManagedSkills(await listManagedSkills()));
						return;
					}
					case "forget": {
						if (!rest || /\s/.test(rest)) {
							ctx.showError(tr("slashResult.skills.forgetUsage"));
							return;
						}
						await deleteManagedSkill(rest);
						await ctx.refreshSkillState();
						ctx.showStatus(tr("slashResult.skills.forgot", { rest }));
						return;
					}
					case "":
					case "help":
						ctx.showStatus(skillUsage());
						return;
					default:
						ctx.showError(tr("slashResult.skills.unknown", { verb, usage: skillUsage() }));
						return;
				}
			} catch (error) {
				ctx.showError(tr("slashResult.skills.error", { error: errorMessage(error) }));
			}
		},
	},
];
