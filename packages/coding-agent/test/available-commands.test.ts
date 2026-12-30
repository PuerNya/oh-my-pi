import { describe, expect, test } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { buildAvailableSlashCommands } from "@oh-my-pi/pi-coding-agent/slash-commands/available-commands";

type FileCommand = { name: string; description: string; content: string; source: string; argumentHint?: string };
const custom = (name: string, description: string, path?: string, source = "project") => ({
	...(path ? { path, resolvedPath: path, source } : {}),
	command: { name, description },
});

async function build(
	session: Record<string, unknown>,
	fileCommands: FileCommand[] = [],
	hostFeatures = { plan: true, loop: true, goal: true },
) {
	const loaded: FileCommand[][] = [];
	const commands = await buildAvailableSlashCommands(
		{
			customCommands: [],
			skills: [],
			sessionManager: { getCwd: () => process.cwd() },
			setSlashCommands: (commands: FileCommand[]) => loaded.push(commands),
			isSpotlightCompactionAvailable: () => false,
			...session,
		} as never,
		hostFeatures,
		async () => fileCommands,
	);
	return { byName: Object.fromEntries(commands.map(command => [command.name, command])), loaded };
}

describe("buildAvailableSlashCommands", () => {
	test("localizes client-specific actions and descriptions without touching command identifiers or loaded prompts", async () => {
		const files = [
			{
				name: "init",
				source: "bundled",
				description: "Generate AGENTS.md for current codebase",
				content: "Do not translate this instruction",
			},
			{
				name: "release",
				source: "via OMP Project",
				description: "Release packages",
				descriptionTranslations: { "zh-Hans": "发布软件包" },
				content: "Release $ARGUMENTS",
			},
		];
		const session = {
			extensionRunner: {
				getRegisteredCommands: () => [
					{
						name: "resources",
						description: "Resource ledger",
						descriptionTranslations: { "zh-Hans": "资源台账" },
					},
				],
			},
			customCommands: [
				custom("review", "User-defined review", "owned.ts"),
				custom("annotate", "Annotate", "bundled:annotate", "bundled"),
				custom("green", "CI", "bundled:green", "bundled"),
			],
		};
		const { byName, loaded } = await withLocale("zh-Hans", () => build(session, files));
		expect(byName.resources).toMatchObject({ name: "resources", source: "extension", description: "资源台账" });
		expect(byName.review.description).toBe("User-defined review");
		expect(byName.annotate.description).toContain("批注");
		expect(byName.green.description).toContain("CI 失败");
		expect(byName.init.description).toContain("生成 AGENTS.md");
		expect(byName.release).toMatchObject({ name: "release", description: "发布软件包", source: "file" });
		expect(loaded[0][1]).toMatchObject({ description: "Release packages", content: "Release $ARGUMENTS" });
		expect(loaded[0][0].content).toBe("Do not translate this instruction");
		expect(byName.dump.description).toContain("纯文本");
		expect(byName.reload.input?.hint).toBe("[tree] [keep]");
		expect(byName.usage.subcommands).toContainEqual(
			expect.objectContaining({
				name: "reset",
				description: expect.stringContaining("重置"),
				usage: "[provider/credential-id|provider/active][:credit-id]",
			}),
		);
	});

	test("returns RPC-safe command metadata with stable sources", async () => {
		const fileCommands = [
			{ name: "notes", description: "Open notes", content: "body", source: "test" },
			{ name: "git-sync", description: "Rebase", content: "body", source: "test", argumentHint: "[base]" },
		];
		const mcpPrompt = custom("server:prompt", "MCP prompt", "mcp:server/prompt");
		const { byName, loaded } = await build(
			{
				extensionRunner: { getRegisteredCommands: () => [{ name: "ext:hello", description: "Extension hello" }] },
				customCommands: [
					mcpPrompt,
					custom("other:prompt", "Classified by path", "mcp:other/prompt"),
					custom("custom:hello", "Custom hello", "custom.ts"),
					custom("green", "Bundled custom command", "green.md", "bundled"),
					custom("legacy", "Legacy fixture"),
				],
				mcpPromptCommands: [mcpPrompt],
				skills: [{ name: "reviewer", description: "Review code", filePath: "/tmp/reviewer/SKILL.md" }],
				skillsSettings: { enableSkillCommands: true },
			},
			fileCommands,
		);
		// File commands are loaded into the session before being advertised.
		expect(loaded).toEqual([fileCommands]);

		expect(byName.usage.subcommands).toContainEqual({ name: "show", description: "Show provider usage and limits" });
		expect(byName.usage.subcommands).toContainEqual({
			name: "reset",
			description: "Spend a saved provider rate-limit reset",
			usage: "[provider/credential-id|provider/active][:credit-id]",
		});
		expect(byName["reset-usage"]).toBeUndefined();
		expect(byName["extended-context"].description).toBe("Toggle extended context");
		expect(byName["skill:reviewer"].description).toBe("Review code");
		expect(byName["git-sync"].input).toEqual({ hint: "[base]" });
		expect(byName.notes.input).toBeUndefined();

		const sources = Object.fromEntries(
			[
				"model",
				"skill:reviewer",
				"ext:hello",
				"server:prompt",
				"other:prompt",
				"custom:hello",
				"green",
				"legacy",
				"notes",
			].map(name => [name, byName[name].source]),
		);
		expect(sources).toEqual({
			model: "builtin",
			"skill:reviewer": "skill",
			"ext:hello": "extension",
			"server:prompt": "mcp_prompt",
			"other:prompt": "mcp_prompt",
			"custom:hello": "custom",
			green: "custom",
			legacy: "custom",
			notes: "file",
		});
	});

	test("advertises /compact spotlight only where Spotlight may serve the session", async () => {
		const off = (await build({ isSpotlightCompactionAvailable: () => false })).byName.compact;
		expect(off.input?.hint).not.toContain("spotlight");
		expect(off.input?.hint).toContain("shake");
		expect(off.subcommands?.map(mode => mode.name)).not.toContain("spotlight");
		const on = (await build({ isSpotlightCompactionAvailable: () => true })).byName.compact;
		expect(on.input?.hint).toContain("spotlight");
		expect(on.subcommands?.map(mode => mode.name)).toContain("spotlight");
	});

	test("does not advertise custom or file commands shadowed by a builtin alias", async () => {
		// ACP resolves builtin aliases before custom/file commands run, so advertising them would mislead.
		const { byName } = await build({ customCommands: [custom("plugin", "My plugin helper")] }, [
			{ name: "models", description: "My models note", content: "body", source: "test" },
		]);
		expect(byName.plugin).toBeUndefined();
		expect(byName.models).toBeUndefined();
		expect(byName.plugins.source).toBe("builtin");
		expect(byName.plugins.aliases).toEqual(["plugin"]);
	});

	test("lists a builtin only where the host runs its feature, and keeps its name reserved elsewhere", async () => {
		const loopFile = [{ name: "loop", description: "My loop note", content: "body", source: "test" }];
		expect((await build({}, loopFile)).byName.loop.source).toBe("builtin");
		// The host cannot run /loop, yet dispatch still resolves the builtin, so the file command is not offered.
		const { byName } = await build({}, loopFile, { plan: true, loop: false, goal: true });
		expect(byName.loop).toBeUndefined();
		expect(byName.plan.source).toBe("builtin");
	});
});
