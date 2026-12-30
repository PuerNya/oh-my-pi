/** Usage-limit waits that end early when a new account is signed in. */
import type { AuthStorage } from "@oh-my-pi/pi-ai";
import { logger, sleepUntil } from "@oh-my-pi/pi-utils";

/** How often a wait checks for logins. Sessions poll out of phase, so a login does not wake them all at once. */
const LOGIN_POLL_MS = 5_000;

/** The request blocked by a usage limit. */
interface UsageLimitedRequest {
	provider: string;
	modelId: string;
	sessionId: string;
}

/**
 * Waits out a usage limit, or until an account signed in after construction can
 * serve the request. Used by turn retries and auto-compaction, whose waits can
 * last days with `retry.waitForUsageReset`.
 *
 * Accounts already known at construction never end the wait early: the caller's
 * deadline accounts for their resets, and a prematurely lifted block would spend
 * retries on an exhausted account.
 */
export class UsageResetWait {
	readonly #auth: AuthStorage;
	readonly #request: UsageLimitedRequest;
	readonly #knownCredentialIds: ReadonlySet<number>;

	constructor(auth: AuthStorage, request: UsageLimitedRequest) {
		this.#auth = auth;
		this.#request = request;
		this.#knownCredentialIds = new Set(this.#credentialBlocks().map(block => block.credentialId));
	}

	/** Returns true only for a usable new login before the wall-clock deadline; rejects on abort. */
	async until(deadlineMs: number, signal: AbortSignal): Promise<boolean> {
		while (true) {
			const pollAtMs = Date.now() + LOGIN_POLL_MS;
			if (pollAtMs >= deadlineMs) {
				await sleepUntil(deadlineMs, signal);
				return false;
			}
			await sleepUntil(pollAtMs, signal);
			const signedIn = await this.#hasUsableNewLogin();
			signal.throwIfAborted();
			if (signedIn) return Date.now() < deadlineMs;
		}
	}

	/** A manual wake may use a credential that has actually become available, never clear a block. */
	async available(): Promise<boolean> {
		await this.#auth.credentials.poll();
		return this.#credentialBlocks().some(
			block => block.blockedUntilMs === undefined || block.blockedUntilMs <= Date.now(),
		);
	}

	#credentialBlocks() {
		const { provider, sessionId, modelId } = this.#request;
		return this.#auth.limits.credentialBlocks(provider, sessionId, modelId);
	}

	async #hasUsableNewLogin(): Promise<boolean> {
		try {
			await this.#auth.credentials.poll();
			return this.#credentialBlocks().some(
				block => block.blockedUntilMs === undefined && !this.#knownCredentialIds.has(block.credentialId),
			);
		} catch (error) {
			// The reset deadline still ends the wait.
			logger.debug("Login check during a usage-limit wait failed", { error: String(error) });
			return false;
		}
	}
}
