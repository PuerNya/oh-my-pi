/**
 * `omp login [provider]` — the terminal counterpart of the in-session `/login`.
 *
 * Authenticates against the same credential store sessions read (local
 * `agent.db`, or the configured auth broker), including OAuth providers
 * contributed by extensions, then re-runs that provider's model discovery so
 * the next session sees the models the credential unlocked.
 */
import * as readline from "node:readline";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import loginCopy from "./login.messages.json" with { type: "json" };
import { getOAuthProviders, isLoginListed } from "@oh-my-pi/pi-ai";
import { LoginCancelledError } from "@oh-my-pi/pi-ai/error";
import { APP_NAME, getProjectDir } from "@oh-my-pi/pi-utils";
import chalk from "@oh-my-pi/pi-utils/chalk";
import { providerDisplayName } from "@oh-my-pi/pi-catalog/compat/auth";
import { ModelRegistry } from "../config/model-registry";
import { Settings } from "../config/settings";
import { discoverAuthStorage, loadCliExtensionProviders } from "../sdk";
import { credentialStoreLabel } from "../session/auth-broker-config";
import { formatLoginIdentity, loginFollowUps, pickOAuthProvider, runTerminalOAuthLogin } from "./oauth-terminal";

/**
 * Log in to `provider`, or to one picked interactively when omitted.
 *
 * An unknown/unavailable provider, a cancelled selection or prompt, and a
 * failed OAuth flow print `Login failed: …` to stderr and set exit code 1.
 */
export async function runLoginCommand(provider: string | undefined): Promise<void> {
	const t = defineMessages(loginCopy);
	const cwd = getProjectDir();
	const settings = await Settings.init({ cwd });
	const authStorage = await discoverAuthStorage(undefined, { settings });
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		const modelRegistry = new ModelRegistry(authStorage);
		// Extensions may register OAuth providers; load them so they are listed.
		await loadCliExtensionProviders(modelRegistry, settings, cwd);

		const providers = getOAuthProviders().filter(p => p.available);
		// The picker offers listed logins; an id given outright may name any of them.
		const providerId =
			provider ??
			(await pickOAuthProvider(
				rl,
				providers.filter(p => isLoginListed(p, authStorage.credentials)),
			));
		const info = providers.find(p => p.id === providerId);
		if (!info) {
			throw new Error(t("security.login.unknown", { provider: providerId, app: APP_NAME }));
		}

		const identity = await runTerminalOAuthLogin(rl, authStorage, info.id, { openBrowser: true });
		if (!identity) {
			process.stdout.write(chalk.yellow(`${t("security.login.noCredentials", { provider: info.name })}\n`));
			return;
		}
		// A provider-scoped online refresh re-runs discovery with the new
		// credential; a fresh cache row fetched before login would otherwise hide
		// the unlocked models until its TTL expires (#5780).
		await modelRegistry.refreshProvider(info.storeCredentialsAs ?? info.id, "online");

		const who = formatLoginIdentity(identity);
		const providerName = providerDisplayName(info.id);
		const loggedIn = who
			? t("security.login.as", { provider: providerName, who })
			: t("security.login.success", { provider: providerName });
		process.stdout.write(chalk.green(`\n${loggedIn}\n`));
		for (const { tone, text } of loginFollowUps(info.id, identity, `\`${APP_NAME} login ${info.id}\``)) {
			process.stdout.write(tone === "warning" ? `\n${chalk.yellow(text)}\n\n` : `${chalk.dim(text)}\n`);
		}
		const destination = await credentialStoreLabel(info.storeCredentialsAs ?? info.id);
		process.stdout.write(chalk.dim(`${t("security.login.saved", { destination })}\n`));
	} catch (error) {
		process.exitCode = 1;
		if (error instanceof LoginCancelledError) {
			// Declining the provider's consent screen is a choice, not a failure.
			process.stderr.write(`${error.message}\n`);
			return;
		}
		process.stderr.write(
			chalk.red(
				`${t("security.login.failed", { error: error instanceof Error ? error.message : String(error) })}\n`,
			),
		);
	} finally {
		rl.close();
		authStorage.close();
	}
}
