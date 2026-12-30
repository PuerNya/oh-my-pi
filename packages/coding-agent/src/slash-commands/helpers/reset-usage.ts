/**
 * Shared helpers for `/usage reset` (TUI selector + ACP) and `omp usage reset`:
 * turn the live per-account reset-credit status into rows, resolve a typed
 * `<provider>/<credential id>` target, and map a redeem outcome code to a
 * human message.
 */
import { groupResetCreditsByClears, type UsageResetCredit } from "@oh-my-pi/pi-ai";
import { providerDisplayName } from "@oh-my-pi/pi-catalog/compat/auth";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { ResetCreditAccountStatus, ResetCreditRedeemOutcome, ResetCreditTarget } from "../../session/auth-storage";
import type { ResetUsageAccount } from "../../modes/view-model/overlays/reset-usage-selector";
import {
	formatUsageResetWindow,
	localizedUsageResetWindow,
	summarizeUsageResetCredits,
} from "../../session/usage-display";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { englishMessages } from "@oh-my-pi/pi-utils/locale";
import resultCopy from "./reset-usage.messages.json" with { type: "json" };

const tr = defineMessages(resultCopy);
const english = englishMessages(resultCopy);

const CODEX_PROVIDER_ID = "openai-codex";
const CLAUDE_PROVIDER_ID = "anthropic";
const STENCIL_PROVIDER_ID = "stencil";

/** Strip control characters and fold line breaks so stored or provider text stays on one line. */
export function oneLine(value: string): string {
	return sanitizeText(value.replace(/[\r\n\t]+/g, " "));
}

/** Provider id a saved-reset target names; `claude`, `codex`, `omp` and `pass` are aliases. */
export function normalizeResetProvider(value: string): string | undefined {
	switch (value.trim().toLowerCase()) {
		case "anthropic":
		case "claude":
			return CLAUDE_PROVIDER_ID;
		case "openai-codex":
		case "codex":
			return CODEX_PROVIDER_ID;
		case "stencil":
		case "omp":
		case "pass":
			return STENCIL_PROVIDER_ID;
		default:
			return undefined;
	}
}

/** A typed `<provider>/<credential id>[:<credit id>]` or `<provider>/active[:<credit id>]` saved-reset target. */
export interface ResetUsageTarget {
	provider: string;
	/** Lowercased account part: a credential id, or `active`. */
	account: string;
	/** The exact saved reset to spend, as the listing names it. */
	creditId?: string;
}

/** Parse a saved-reset target; errors point at `command`, which lists the choices. */
export function parseResetUsageTarget(arg: string, command: string, tui = false): ResetUsageTarget | { error: string } {
	const say = tui ? tr : english;
	const text = arg.trim();
	const slash = text.indexOf("/");
	if (slash <= 0)
		return {
			error: say("security.slashResult.reset.choose", { command }),
		};
	const provider = normalizeResetProvider(text.slice(0, slash));
	if (!provider) {
		return {
			error: say("security.slashResult.reset.unknown", { provider: oneLine(text.slice(0, slash)) }),
		};
	}
	const rest = text.slice(slash + 1);
	const colon = rest.indexOf(":");
	const account = (colon < 0 ? rest : rest.slice(0, colon)).trim().toLowerCase();
	if (colon < 0) return { provider, account };
	const creditId = rest.slice(colon + 1).trim();
	if (!creditId) {
		return { error: say("security.slashResult.reset.colon", { command }) };
	}
	return { provider, account, creditId };
}

/** The limits a credit clears, in words; undefined when the provider does not report them (Codex). */
function describeClears(credit: UsageResetCredit, say: typeof tr): string | undefined {
	const clears = credit.clears ?? [];
	return clears.length > 0
		? say("security.slashResult.reset.clears", {
				windows: clears.map(say === tr ? localizedUsageResetWindow : formatUsageResetWindow).join(" + "),
			})
		: undefined;
}

/** `<id> “title”` for one credit. */
function nameCredit(credit: UsageResetCredit): string {
	return credit.title ? `${oneLine(credit.id)} “${oneLine(credit.title)}”` : oneLine(credit.id);
}

/** `<id> “title” (clears …)`, leaving out coverage the provider does not report. */
function nameCreditWithClears(credit: UsageResetCredit, say: typeof tr): string {
	const clears = describeClears(credit, say);
	return clears ? `${nameCredit(credit)} (${clears})` : nameCredit(credit);
}

/** One credit's id, title, what it clears, whether it can be spent now, and expiry. */
export function formatResetCreditLine(account: ResetUsageAccount, credit: UsageResetCredit, tui = false): string {
	const say = tui ? tr : english;
	const next = account.target.creditId;
	let usable: string;
	if (credit.usable === false || (credit.status !== undefined && credit.status !== "available")) {
		const offeredFirst =
			account.provider === CLAUDE_PROVIDER_ID &&
			next &&
			next !== credit.id &&
			credit.status !== "redeemed" &&
			credit.status !== "expired"
				? say("security.slashResult.reset.offeredFirst", { next: oneLine(next) })
				: "";
		usable = say("security.slashResult.reset.notUsable", {
			status: oneLine(credit.status ?? say("security.slashResult.reset.unavailableFallback")),
			offeredFirst,
		});
	} else {
		usable = say("security.slashResult.reset.usable");
	}
	if (account.provider === CLAUDE_PROVIDER_ID && next === credit.id) usable += say("security.slashResult.reset.next");
	const count =
		credit.remainingCount !== undefined && credit.remainingCount !== 1
			? say("security.slashResult.reset.remaining", { count: credit.remainingCount })
			: "";
	const expires = credit.expiresAt
		? say("security.slashResult.reset.expiry", { expires: oneLine(credit.expiresAt) })
		: "";
	const clears = describeClears(credit, say);
	return `${nameCredit(credit)}${clears ? ` · ${clears}` : ""} · ${usable}${count}${expires}`;
}

/** `<command> <provider>/<credential id>:<credit id>`, the exact spend of one credit. */
function creditCommand(command: string, account: ResetUsageAccount, credit: UsageResetCredit): string {
	return `${command} ${account.provider}/${account.target.credentialId}:${credit.id}`;
}

/**
 * The account's spendable credits when they clear different limits, so spending without
 * naming one would pick a reset type for the user; otherwise undefined. The one decision
 * behind both the typed refusal and the selector's per-reset rows.
 */
export function resetCreditChoice(account: ResetUsageAccount): UsageResetCredit[] | undefined {
	const credits = account.credits ?? [];
	const unspent = groupResetCreditsByClears(credits);
	if (unspent.length <= 1) return undefined;
	const spendable = new Set(unspent.flat());
	return credits.filter(credit => spendable.has(credit));
}

/**
 * The listed account a saved-reset target names, when it has a reset to spend
 * now; otherwise the message saying why nothing will be spent. A credit id
 * spends exactly that credit. Without one, an account holding credits that
 * clear different limits is refused, so a reset type is never picked for the user.
 */
export function resolveResetUsageTarget(
	accounts: readonly ResetUsageAccount[],
	arg: string,
	command: string,
	tui = false,
): { account: ResetUsageAccount } | { error: string } {
	const say = tui ? tr : english;
	const target = parseResetUsageTarget(arg, command, tui);
	if ("error" in target) return target;
	const credentialId = /^\d+$/.test(target.account) ? Number(target.account) : undefined;
	const account = accounts.find(candidate => {
		if (candidate.provider !== target.provider) return false;
		if (target.account === "active") return candidate.active;
		return credentialId !== undefined && candidate.target.credentialId === credentialId;
	});
	if (!account) {
		return {
			error: say("security.slashResult.reset.noMatch", { arg: oneLine(arg.trim()), command }),
		};
	}
	const who = `${oneLine(account.label)} [${oneLine(account.providerLabel)}]`;
	if (account.error) {
		return {
			error: say("security.slashResult.reset.unavailable", { who, error: oneLine(account.error) }),
		};
	}
	const credits = account.credits ?? [];
	if (target.creditId !== undefined) {
		const chosen = credits.find(credit => credit.id === target.creditId);
		if (!chosen) {
			const known = credits.map(credit => oneLine(credit.id)).join(", ");
			return {
				error: say("security.slashResult.reset.unknownCredit", {
					who,
					credit: oneLine(target.creditId),
					known: known ? say("security.slashResult.reset.known", { known }) : "",
					command,
				}),
			};
		}
		const next = account.target.creditId;
		if (account.provider === CLAUDE_PROVIDER_ID && chosen.id !== next) {
			const offered = next ? credits.find(credit => credit.id === next) : undefined;
			const offer = offered
				? say("security.slashResult.reset.offered", {
						offered: nameCreditWithClears(offered, say),
						chosen: nameCreditWithClears(chosen, say),
						command: creditCommand(command, account, offered),
					})
				: say("security.slashResult.reset.noClaudeOffer", {
						credit: nameCreditWithClears(chosen, say),
						reason: account.unavailableReason ? ` (${oneLine(account.unavailableReason)})` : "",
					});
			return { error: say("security.slashResult.reset.noSpend", { who, offer }) };
		}
		if (
			account.redeemableCount <= 0 ||
			chosen.usable === false ||
			(chosen.status !== undefined && chosen.status !== "available")
		) {
			const reason = account.unavailableReason ?? chosen.status;
			return {
				error: say("security.slashResult.reset.cannotUse", {
					who,
					credit: nameCredit(chosen),
					reason: reason ? ` (${oneLine(reason)})` : "",
				}),
			};
		}
		return { account: { ...account, credit: chosen, target: { ...account.target, creditId: chosen.id } } };
	}
	if (account.redeemableCount <= 0) {
		const reason = account.unavailableReason ? ` (${oneLine(account.unavailableReason)})` : "";
		return {
			error: say("security.slashResult.reset.none", { who, reason }),
		};
	}
	const choice = resetCreditChoice(account);
	if (choice) {
		const lines = [say("security.slashResult.reset.multiple", { who })];
		for (const credit of choice) {
			lines.push(
				`  - ${formatResetCreditLine(account, credit, tui)}`,
				`    ${creditCommand(command, account, credit)}`,
			);
		}
		return { error: lines.join("\n") };
	}
	return { account };
}

/**
 * One listing entry: identity, provider, the account's `<provider>/<credential id>`
 * target and its resets, then one line per credit with its id, title and what it clears.
 */
export function formatResetUsageAccountLine(account: ResetUsageAccount): string {
	let detail: string;
	if (account.error) {
		detail = tr("security.slashResult.reset.listUnavailable", { error: oneLine(account.error) });
	} else {
		detail = tr("security.slashResult.reset.listCounts", {
			saved: account.availableCount,
			usable: account.redeemableCount,
		});
		if (account.expiresAt)
			detail += tr("security.slashResult.reset.listExpiry", { expires: oneLine(account.expiresAt) });
		if (account.redeemableCount === 0 && account.unavailableReason) {
			detail += ` (${oneLine(account.unavailableReason)})`;
		}
	}
	const lines = [
		`- ${oneLine(account.label)} [${oneLine(account.providerLabel)} · ${account.provider}/${account.target.credentialId}]: ${detail}${account.active ? tr("security.slashResult.reset.listActive") : ""}`,
	];
	for (const credit of account.error ? [] : (account.credits ?? [])) {
		lines.push(`    ${formatResetCreditLine(account, credit, true)}`);
	}
	return lines.join("\n");
}

/** Map one account's live reset status to a selector row. */
export function toResetUsageAccount(status: ResetCreditAccountStatus, tui = false): ResetUsageAccount {
	const say = tui ? tr : english;
	const provider = status.provider;
	const providerLabel = providerDisplayName(provider);
	const credit = status.nextCreditId
		? status.credits.find(candidate => candidate.id === status.nextCreditId)
		: (status.credits.find(candidate => candidate.usable !== false) ?? status.credits[0]);
	const advertisedRedeemable = status.redeemableCount ?? status.availableCount;
	const summary = summarizeUsageResetCredits(status, undefined, tui);
	// Claude's listing endpoint chooses the one grant that may be spent.
	// Never degrade a missing pin into "spend whichever grant is current".
	const redeemableCount = provider === CLAUDE_PROVIDER_ID && !status.nextCreditId ? 0 : advertisedRedeemable;
	const identity = status.email ?? status.accountId ?? say("security.slashResult.reset.identity");
	const organization = status.orgName ?? status.orgId;
	const label = organization ? `${identity} · ${organization}` : identity;
	const unavailableReason =
		summary?.unavailableReason ??
		(provider === CLAUDE_PROVIDER_ID && advertisedRedeemable > 0 && !status.nextCreditId
			? say("security.slashResult.reset.unsafe")
			: undefined) ??
		(status.availableCount > 0 && redeemableCount === 0 ? say("security.slashResult.reset.notNow") : undefined);
	return {
		label,
		provider,
		providerLabel,
		availableCount: status.availableCount,
		redeemableCount,
		target: {
			credentialId: status.credentialId,
			provider,
			...(status.accountId ? { accountId: status.accountId } : {}),
			...(status.email ? { email: status.email } : {}),
			...(status.orgId ? { orgId: status.orgId } : {}),
			...(status.nextCreditId ? { creditId: status.nextCreditId } : {}),
		} satisfies ResetCreditTarget,
		active: status.active,
		error: status.error,
		unavailableReason,
		expiresAt: summary?.soonestExpiry,
		credit,
		credits: status.credits,
	};
}

/**
 * Map live per-account reset status to selector rows. Sorted with the active
 * account first, then most-credits, then label.
 */
export function toResetUsageAccounts(statuses: ResetCreditAccountStatus[], tui = false): ResetUsageAccount[] {
	return statuses
		.map(status => toResetUsageAccount(status, tui))
		.sort((a, b) => {
			if (a.active !== b.active) return a.active ? -1 : 1;
			if (a.redeemableCount !== b.redeemableCount) return b.redeemableCount - a.redeemableCount;
			if (a.availableCount !== b.availableCount) return b.availableCount - a.availableCount;
			if (a.provider !== b.provider) return a.provider.localeCompare(b.provider);
			return a.label.localeCompare(b.label);
		});
}

/** Why the selector cannot spend `credit` now; undefined for the offered, usable grant. */
function selectorCreditUnavailable(account: ResetUsageAccount, credit: UsageResetCredit): string | undefined {
	if (credit.status === "redeemed" || credit.status === "expired") return credit.status;
	const next = account.target.creditId;
	if (account.provider === CLAUDE_PROVIDER_ID && credit.id !== next) {
		return next
			? tr("security.slashResult.reset.first", { next: oneLine(next) })
			: tr("security.slashResult.reset.noOffer");
	}
	if (
		account.redeemableCount <= 0 ||
		credit.usable === false ||
		(credit.status !== undefined && credit.status !== "available")
	) {
		return account.unavailableReason ?? credit.status ?? tr("security.slashResult.reset.unusable");
	}
	return undefined;
}

/**
 * Rows for the `/usage reset` selector. An account whose resets clear different limits
 * gets one row per reset, so the user picks the reset type: only the offered, usable one
 * can be confirmed, and its row carries its id. Any other account keeps one row, with
 * a line per credit for its details.
 */
export function toResetSelectorAccounts(statuses: ResetCreditAccountStatus[]): ResetUsageAccount[] {
	return toResetUsageAccounts(statuses, true).flatMap(account => {
		if (account.error) return [account];
		const credits = account.credits ?? [];
		if (!resetCreditChoice(account)) {
			return [{ ...account, creditLines: credits.map(credit => formatResetCreditLine(account, credit, true)) }];
		}
		const unpinned = { ...account.target };
		delete unpinned.creditId;
		return credits.map(credit => {
			const unavailable = selectorCreditUnavailable(account, credit);
			return {
				...account,
				availableCount: credit.remainingCount ?? 1,
				redeemableCount: unavailable ? 0 : 1,
				unavailableReason: unavailable,
				expiresAt: credit.expiresAt,
				credit,
				creditLine: formatResetCreditLine(account, credit, true),
				target: unavailable ? unpinned : { ...unpinned, creditId: credit.id },
			};
		});
	});
}

/** Human-facing summary of a redeem outcome for status lines and ACP output. */
export function describeRedeemOutcome(outcome: ResetCreditRedeemOutcome, label: string, tui = false): string {
	const say = tui ? tr : english;
	const provider = outcome.provider ? ` (${providerDisplayName(outcome.provider)})` : "";
	const reason = outcome.reason ? ` — ${outcome.reason}` : "";
	switch (outcome.code) {
		case "reset": {
			const cleared = outcome.cleared ?? [];
			const scope =
				cleared.length === 1 && cleared[0] === "anthropic:5h"
					? say("security.slashResult.reset.claude")
					: cleared.length > 0
						? cleared.length === 1
							? say("security.slashResult.reset.oneWindow")
							: say("security.slashResult.reset.windows")
						: say("security.slashResult.reset.refreshed");
			return say("security.slashResult.reset.applied", { label, provider, scope });
		}
		case "already_redeemed":
			return say("security.slashResult.reset.redeemed", { label, provider });
		case "no_credit":
			return say("security.slashResult.reset.noSaved", { label, provider, reason });
		case "credit_list_failed":
			return say("security.slashResult.reset.network", { label, provider });
		case "nothing_to_reset":
			return say("security.slashResult.reset.noNeed", { label, provider });
		case "plan_inactive":
			return say("security.slashResult.reset.inactive", { label, provider });
		case "reset_requires_login":
			return say("security.slashResult.reset.login", { label, provider });
		case "no_account":
			return say("security.slashResult.reset.missing", { label, provider });
		case "account_unavailable":
			return say("security.slashResult.reset.auth", { label, provider });
		case "offer_changed":
			return say("security.slashResult.reset.changed", {
				label,
				provider,
				detail: outcome.creditId ? say("security.slashResult.reset.notNext", { id: outcome.creditId }) : "",
			});
		case "credit_choice_required":
			return say("security.slashResult.reset.specify", { label, provider });
		case "reset_in_progress":
			return say("security.slashResult.reset.pending", { label, provider });
		case "reset_unconfirmed":
		case "network_error":
		case "malformed_response":
			return say("security.slashResult.reset.uncertain", { label, provider, reason });
		default:
			return say("security.slashResult.reset.unconfirmed", { label, provider, code: outcome.code, reason });
	}
}
