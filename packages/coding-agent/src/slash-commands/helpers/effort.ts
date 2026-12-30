import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { resolveServedEffortForModel } from "@oh-my-pi/pi-catalog/model-thinking";
import type { AgentViewSession } from "../../session/agent-session-handle";
import { type ConfiguredThinkingLevel } from "../../utils/render-utils";
import { AUTO_THINKING, parseCliThinkingLevel } from "../../thinking/levels";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { browserMessages } from "@oh-my-pi/pi-utils/locale";
import copy from "./effort.messages.json" with { type: "json" };

const msg = defineMessages(copy);
const english = browserMessages(copy, "en-US");

/** Text shown when the active model has no thinking dial. */
export function noThinkingMessage(session: AgentViewSession, tui = false): string {
	const model = session.model;
	const tr = tui ? msg : english;
	return model
		? tr("slash.mode.effort.unsupported", { model: `${model.provider}/${model.id}` })
		: tr("slash.mode.effort.noModel");
}

/**
 * Resolve an `/effort <level>` argument to a selector the active model
 * accepts, or the message explaining why it cannot be applied. Shared by the
 * text/ACP handler and the TUI handler.
 */
export function resolveThinkingArgument(
	session: AgentViewSession,
	args: string,
	tui = false,
): { level: ConfiguredThinkingLevel } | { error: string } {
	if (!session.model?.reasoning) return { error: noThinkingMessage(session, tui) };
	const choices = session.getAvailableEffortSelectors();
	const selector = args.trim().toLowerCase();
	const parsed = parseCliThinkingLevel(selector);
	const level =
		parsed === undefined ||
		parsed === AUTO_THINKING ||
		parsed === ThinkingLevel.Off ||
		parsed === ThinkingLevel.Inherit
			? parsed
			: resolveServedEffortForModel(session.model, parsed);
	if (level === undefined || !choices.includes(level)) {
		return {
			error: (tui ? msg : english)("slash.mode.effort.unknown", { selector, choices: choices.join(", ") }),
		};
	}
	return { level };
}
