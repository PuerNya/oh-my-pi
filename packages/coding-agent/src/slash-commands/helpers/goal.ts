/**
 * `/goal` argument parsing and reporting shared by the interactive command and
 * the RPC goal controller, so both hosts accept the same forms and say the same things.
 */
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import type { GoalModeState } from "../../goals/state";
import { formatCoarseDuration } from "../../modes/view-model/chrome/format";
import { t } from "../slash-i18n";
import copy from "./goal.messages.json" with { type: "json" };

const msg = defineMessages(copy);

export type GoalSubcommand = "set" | "show" | "pause" | "resume" | "drop" | "budget";

const GOAL_SUBCOMMANDS = new Set<GoalSubcommand>(["set", "show", "pause", "resume", "drop", "budget"]);

export function goalAlreadyActive(): string {
	return msg("slash.goal.alreadyActive");
}

export function goalResumeFirst(): string {
	return msg("slash.goal.resumeFirst");
}

/**
 * Split `/goal` arguments into a known subcommand and the text after it.
 * @param args raw text after `/goal`
 * @returns the subcommand (undefined when the first word is not one) and the remaining text
 */
export function parseGoalSubcommand(args: string): {
	sub: GoalSubcommand | undefined;
	rest: string;
} {
	const trimmed = args.trim();
	if (!trimmed) return { sub: undefined, rest: "" };
	const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
	if (!match) return { sub: undefined, rest: trimmed };
	const first = match[1].toLowerCase();
	if (GOAL_SUBCOMMANDS.has(first as GoalSubcommand)) {
		return { sub: first as GoalSubcommand, rest: match[2]?.trim() ?? "" };
	}
	return { sub: undefined, rest: trimmed };
}

/**
 * Parse a `/goal budget` argument.
 * @param raw a positive integer token budget, or `off` to clear it
 * @returns the new budget (undefined clears it), or the refusal to show
 */
export function parseGoalBudget(raw: string): number | undefined | { error: string } {
	const trimmed = raw.trim().toLowerCase();
	if (trimmed === "off") return undefined;
	// The whole argument must be the number: `12k` or `1e6` is refused, not read as 12 or 1.
	const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : 0;
	if (!Number.isSafeInteger(parsed) || parsed <= 0) return { error: msg("slash.goal.invalidBudget") };
	return parsed;
}

/**
 * Describe a goal for `/goal show`: objective, status, token use and time spent.
 * @param state the session's goal mode state
 * @returns one line per field
 */
export function formatGoalDetails(state: GoalModeState): string {
	const { goal } = state;
	const used = goal.tokensUsed.toLocaleString();
	const budgetLine =
		goal.tokenBudget !== undefined
			? msg("slash.goal.budget", {
					used,
					budget: goal.tokenBudget.toLocaleString(),
					left: Math.max(0, goal.tokenBudget - goal.tokensUsed).toLocaleString(),
				})
			: msg("slash.goal.unlimited", { used });
	return [
		msg("slash.goal.objective", { objective: goal.objective }),
		msg(state.enabled ? "slash.goal.status" : "slash.goal.paused", { status: t(`slash.goal.status.${goal.status}`) }),
		msg("slash.goal.tokens", { tokens: budgetLine }),
		msg("slash.goal.time", { time: formatCoarseDuration(goal.timeUsedSeconds * 1000) }),
	].join("\n");
}
