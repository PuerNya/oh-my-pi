import { describe, expect, spyOn, test } from "bun:test";
import { type CommandMetadata, renderRootHelp } from "@oh-my-pi/pi-utils/cli";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { loginHelp } from "../src/cli/command-help";
import { getExtraHelpText } from "../src/cli/help-extra";
import { launchHelp } from "../src/commands/launch-help";

/** Names advertised as "NAME - description" lines in root help. */
function advertisedEnvVars(help: string): string[] {
	return [...help.matchAll(/^\s{2}([A-Z][A-Z0-9_]+)\s+-\s/gm)].map(match => match[1]);
}

describe("root CLI help", () => {
	test("localizes cached metadata without changing example commands or environment names", () => {
		const commands = new Map<string, CommandMetadata>([
			["launch", launchHelp],
			["login", loginHelp],
		]);
		function help() {
			let text = "";
			const output = spyOn(process.stdout, "write").mockImplementation(chunk => {
				text += String(chunk);
				return true;
			});
			try {
				renderRootHelp({ bin: "omp", version: "1", commands });
				return text + getExtraHelpText();
			} finally {
				output.mockRestore();
			}
		}
		const chinese = withLocale("zh-Hans", help);
		const english = withLocale("en-US", help);
		expect(chinese).toContain("登录模型提供商");
		expect(chinese).toContain("--lang=<value>");
		expect(chinese).toContain("界面语言");
		expect(chinese).toContain("# 带初始提示的交互模式");
		expect(chinese).toContain('"List all .ts files in src/"');
		expect(chinese).toContain("读取文件、目录、URL、归档和数据库");
		expect(english).toContain("Log in to a model provider");
		expect(english).toContain("# Interactive mode with initial prompt");
		expect(advertisedEnvVars(chinese)).toEqual(advertisedEnvVars(english));
	});
	test("omits the unsupported Anthropic search base URL and keeps the search API key", () => {
		const help = getExtraHelpText();
		expect(help).not.toContain("ANTHROPIC_SEARCH_BASE_URL");
		expect(advertisedEnvVars(help)).toContain("ANTHROPIC_SEARCH_API_KEY");
	});
});
