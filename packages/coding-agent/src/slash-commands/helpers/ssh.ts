import { errorMessage, getSSHConfigPath } from "@oh-my-pi/pi-utils";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { reset as resetCapabilities } from "../../capability";
import { addSSHHost, readSSHConfigFile, removeSSHHost, type SSHHostConfig } from "../../ssh/config-writer";
import { parseCommandArgs } from "../../utils/command-args";
import type { ParsedSlashCommand, SlashCommandResult, SlashCommandRuntime } from "../types";
import { type ConfigScope, commandConsumed, parseNamedScopeArgs, parseSubcommand, usage } from "./parse";
import copy from "./ssh.messages.json" with { type: "json" };

const msg = defineMessages(copy);

interface ParsedSshAddArgs {
	name?: string;
	scope: ConfigScope;
	host?: SSHHostConfig;
}

function parseSshAddArgs(rest: string): ParsedSshAddArgs | { error: string } {
	const tokens = parseCommandArgs(rest);
	const parsed: ParsedSshAddArgs = { scope: "project" };
	const options: Partial<SSHHostConfig> = {};
	let index = 0;
	if (tokens.length > 0 && !tokens[0]!.startsWith("-")) {
		parsed.name = tokens[0];
		index = 1;
	}
	for (; index < tokens.length; index += 2) {
		const arg = tokens[index]!;
		const value = tokens[index + 1];
		if (arg === "--scope") {
			if (value !== "project" && value !== "user") return { error: msg("security.ssh.invalidScope") };
			parsed.scope = value;
			continue;
		}
		const field = arg === "--host" ? "host" : arg === "--user" ? "username" : arg === "--key" ? "keyPath" : undefined;
		if (field) {
			if (!value) return { error: msg("security.ssh.missingValue", { arg }) };
			options[field] = value;
		} else if (arg === "--port") {
			if (!value) return { error: msg("security.ssh.missingValue", { arg }) };
			// `parseInt` accepts trailing garbage ("22oops" → 22): require digits only.
			const port = /^\d+$/.test(value) ? Number.parseInt(value, 10) : 0;
			if (port < 1 || port > 65535) return { error: msg("security.ssh.invalidPort") };
			options.port = port;
		} else {
			return { error: msg("security.ssh.unknownOption", { arg }) };
		}
	}
	const { host, username, port, keyPath } = options;
	if (host) {
		parsed.host = {
			host,
			...(username ? { username } : {}),
			...(port ? { port } : {}),
			...(keyPath ? { keyPath } : {}),
		};
	}
	return parsed;
}

async function handleListCommand(runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	try {
		const [userConfig, projectConfig] = await Promise.all([
			readSSHConfigFile(getSSHConfigPath("user", runtime.cwd)),
			readSSHConfigFile(getSSHConfigPath("project", runtime.cwd)),
		]);
		// The capability loader resolves project before user: list project hosts first and
		// skip shadowed user duplicates, so a shared host shows under the scope in effect.
		const rows = new Map<string, string>();
		const scopes = [
			["project", projectConfig.hosts],
			["user", userConfig.hosts],
		] as const;
		for (const [scope, hosts] of scopes) {
			for (const name in hosts) {
				if (rows.has(name)) continue;
				const config = hosts[name]!;
				rows.set(name, `${name} | ${config.host} | ${config.username ?? "-"} | ${config.port ?? 22} [${scope}]`);
			}
		}
		await runtime.output(rows.size === 0 ? msg("slash.ssh.empty") : [...rows.values()].join("\n"));
	} catch (err) {
		return usage(msg("slash.ssh.listFailed", { error: errorMessage(err) }), runtime);
	}
}

async function handleRemoveCommand(rest: string, runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	const parsed = parseNamedScopeArgs(rest.split(/\s+/).filter(Boolean));
	if (parsed.error) return usage(parsed.error, runtime);
	if (!parsed.name) return usage(msg("security.ssh.removeUsage"), runtime);
	try {
		await removeSSHHost(getSSHConfigPath(parsed.scope, runtime.cwd), parsed.name);
		resetCapabilities();
		await runtime.output(msg("security.ssh.removed", { name: parsed.name, scope: parsed.scope }));
	} catch (err) {
		return usage(msg("security.ssh.removeFailed", { error: errorMessage(err) }), runtime);
	}
}

async function handleAddCommand(rest: string, runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	if (!rest) return usage(msg("security.ssh.addUsage"), runtime);
	const parsed = parseSshAddArgs(rest);
	if ("error" in parsed) return usage(parsed.error, runtime);
	if (!parsed.name) return usage(msg("security.ssh.nameRequired"), runtime);
	if (!parsed.host) return usage(msg("security.ssh.hostRequired"), runtime);
	try {
		await addSSHHost(getSSHConfigPath(parsed.scope, runtime.cwd), parsed.name, parsed.host);
		resetCapabilities();
		await runtime.output(msg("security.ssh.added", { name: parsed.name, scope: parsed.scope }));
	} catch (err) {
		return usage(msg("security.ssh.addFailed", { error: errorMessage(err) }), runtime);
	}
}

/** ACP/text-mode `/ssh` handler. Shared by both dispatchers via the spec. */
export async function handleSshAcp(
	command: ParsedSlashCommand,
	runtime: SlashCommandRuntime,
): Promise<SlashCommandResult> {
	const { verb, rest } = parseSubcommand(command.args);
	switch (verb) {
		case "":
		case "help":
			await runtime.output(msg("security.ssh.help"));
			return commandConsumed();
		case "list":
			return (await handleListCommand(runtime)) ?? commandConsumed();
		case "remove":
		case "rm":
			return (await handleRemoveCommand(rest, runtime)) ?? commandConsumed();
		case "add":
			return (await handleAddCommand(rest, runtime)) ?? commandConsumed();
		default:
			return usage(msg("slash.ssh.unknown", { verb }), runtime);
	}
}
