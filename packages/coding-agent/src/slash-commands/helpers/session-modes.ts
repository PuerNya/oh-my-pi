import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import type { AgentSession } from "../../session/agent-session";
import {
	cfgComputerDisplay,
	cfgComputerEnabled,
	cfgComputerMaxHeight,
	cfgComputerMaxWidth,
	cfgComputerTakeover,
} from "../../tools/settings";
import messages from "./session-modes.messages.json" with { type: "json" };

const tr = defineMessages(messages);

/** Snapshot the effective settings once, including the prelude actually loaded by this session. */
export function captureSessionModes(session: AgentSession): () => [label: string, value: string][] {
	const settings = session.settings;
	const fast = session.isUltrafastModeEnabled()
		? "slashResult.mode.ultrafast"
		: session.isFastModeEnabled()
			? "slashResult.mode.priority"
			: "slashResult.mode.off";
	const slow = !session.isSlowModeEnabled()
		? "slashResult.mode.off"
		: session.model?.provider === "anthropic"
			? "slashResult.mode.lowPriority"
			: "slashResult.mode.flex";
	const limit = slow === "slashResult.mode.lowPriority" ? session.getAnthropicSlowModeLabel() : undefined;
	const computerEnabled = cfgComputerEnabled.get(settings);
	const computerActive = session.getEvalPreludes().some(definition => definition.name === "computer");
	const computer = `display=${cfgComputerDisplay.get(settings)}, maxWidth=${cfgComputerMaxWidth.get(settings)}, maxHeight=${cfgComputerMaxHeight.get(settings)}, takeover=${cfgComputerTakeover.get(settings)}`;
	return () => [
		[tr("slashResult.mode.fastTier"), tr(fast)],
		[tr("slashResult.mode.slow"), limit ?? tr(slow)],
		[tr("slashResult.mode.computer"), tr(computerEnabled ? "slashResult.mode.enabled" : "slashResult.mode.disabled")],
		[tr("slashResult.mode.prelude"), tr(computerActive ? "slashResult.mode.active" : "slashResult.mode.inactive")],
		[tr("slashResult.mode.settings"), computer],
	];
}

/** Speed-tier selection and effective computer-use settings shown by `/session info`. */
export function sessionModeRows(session: AgentSession): [label: string, value: string][] {
	return captureSessionModes(session)();
}
