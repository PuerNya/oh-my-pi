import { t } from "./slash-i18n";
import { clearSubmittedText, runWithDetachedDraft } from "./helpers/draft";
import { languageCommand } from "../i18n/service";
import { feedback } from "../modes/view-model/chrome/status-notice";
import { stripDraftPrefix } from "../modes/view-model/prompt/queue-input";
import * as path from "node:path";
import type { Api, Model } from "@oh-my-pi/pi-ai";
import { serviceTierFamily } from "@oh-my-pi/pi-ai/types";
import { hasKnownNativeToolCalls } from "@oh-my-pi/pi-catalog/compat/native-tool-calls";
import { AgentBusyError } from "@oh-my-pi/pi-agent-core";
import { errorMessage, prompt } from "@oh-my-pi/pi-utils";
import {
	formatModelString,
	getModelMatchPreferences,
	type ResolveCliModelResult,
	resolveCliModel,
	splitCliModelSpeed,
} from "../config/model-resolver";
import {
	MODEL_SPEED_TIERS,
	type ModelSpeed,
	modelSpeedError,
	realizesServiceTierSetting,
} from "../config/service-tier";
import type { Settings } from "../config/settings";
import {
	applyModelPreset,
	deleteModelPreset,
	findActiveModelPreset,
	formatModelPresetSwitch,
	getModelPresetNames,
	isValidModelPresetName,
	type ModelPresetSession,
	saveSessionModelPreset,
} from "../config/model-presets";
import { describeLoopCondition } from "../modes/loop-condition";
import { describeLoopLimitRuntime } from "../modes/loop-limit";
import type { InteractiveModeContext } from "../modes/types";
import ratchetKickoffPrompt from "../prompts/ratchet-kickoff.md" with { type: "text" };
import type { AgentSession } from "../session/agent-session";
import { isLocalAgentSession } from "../session/agent-session-handle";
import { modelMentionSelector } from "../session/model-mention-syntax";
import { describePreferredModel } from "../session/retry-fallback-reason";
import type { SamplingParameter } from "../session/session-entries";
import { CLI_THINKING_LEVELS } from "../thinking/cli-levels";
import { getConfiguredThinkingLevelMetadata } from "../thinking/levels";
import { dosePresets, formatDoses, parseDoses } from "./helpers/dose";
import { noThinkingMessage, resolveThinkingArgument } from "./helpers/effort";
import { parseSubcommand, usage } from "./helpers/parse";
import { handleSecurityCommand } from "./helpers/security";
import { inlineChoice, replyHandlers, subcommands, thenClear, toggleTarget } from "./helpers/spec-handlers";
import { buildArgumentCompletions, buildEffortArgumentCompletions } from "./builtin-completions";
import type {
	GoalCommandResult,
	SlashCommandResult,
	SlashCommandRuntime,
	SlashCommandSpec,
	TuiSlashCommandRuntime,
} from "./types";
import { cfgComputerEnabled, cfgRatchetEnabled } from "../tools/settings";
import { COMPUTER_PRELUDE, switchPrelude } from "../eval/mentionable-preludes";
import { cfgPrewalkFrom, cfgPrewalkInto, cfgSkillful } from "../session/settings";
import { formatSlowModeResetClock } from "../session/anthropic-slow-mode";
import { cfgExtendedContext } from "../session/context-settings";
import { cfgGoalEnabled } from "../goals/settings";
import { cfgPlanEnabled } from "../plan-mode/settings";
import { formatKeyHint } from "../ui/keys/hints";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { bindChoiceLabels } from "../utils/render-utils";
import copy from "./builtin-modes.messages.json" with { type: "json" };

const msg = defineMessages(copy);

/**
 * Resolve a `/model` / `/switch` / `/prewalk` selector the way `omp bench` and
 * `--model` do: exact `provider/id`, fuzzy ids (`opus`), role aliases (`@smol`,
 * `smol`), and `:level` thinking suffixes. A leading `^` (the composer's model
 * mention completion) is accepted. Unqualified selectors prefer the session's
 * `--models` scope, else the authenticated set, before the full catalog.
 */
function resolveSessionModelSelector(
	selector: string,
	session: AgentSession,
	settings: Settings,
): ResolveCliModelResult {
	const scoped = session.scopedModels.map(entry => entry.model);
	return resolveCliModel({
		cliModel: modelMentionSelector(selector),
		modelRegistry: session.modelRegistry,
		availableModels: scoped.length > 0 ? scoped : undefined,
		settings,
		preferences: getModelMatchPreferences(settings),
	});
}

/** A `/model` or `/switch` selection: the resolved model plus its `:<speed>` suffix, if any. */
type ModelSwitch = ResolveCliModelResult & { speed?: ModelSpeed };

/** Resolve a `/model` / `/switch` selector, splitting a `:<speed>` suffix off it as `--model` does (`opus:high:fast`). */
function resolveModelSwitch(selector: string, session: AgentSession, settings: Settings): ModelSwitch {
	const { base, speed } = splitCliModelSpeed(modelMentionSelector(selector), () => session.modelRegistry.getAll());
	return { ...resolveSessionModelSelector(base, session, settings), speed };
}

/** TUI `/model <selector>` and `/switch <selector>`: a session-only switch, like a pick in either picker. */
async function switchModelTui(selector: string, ctx: InteractiveModeContext): Promise<void> {
	const { model, thinkingLevel, speed, warning } = resolveModelSwitch(selector, ctx.session, ctx.settings);
	if (!model) {
		ctx.showError(msg("slash.mode.modelUnknown", { selector }));
		return;
	}
	const speedError = speed && modelSpeedError(model, speed);
	if (speedError) {
		ctx.showError(speedError);
		return;
	}
	if (warning) ctx.showStatus(warning);
	await ctx.switchSessionModel(model, thinkingLevel, speed);
}

type ResolvedModel = { model: Model<Api>; thinkingLevel: ResolveCliModelResult["thinkingLevel"] };

/** Resolve a `/prewalk` selector to a model with configured auth, or the reason it cannot be used. */
function resolveAuthedModel(selector: string, runtime: SlashCommandRuntime): ResolvedModel | string {
	const { model, thinkingLevel, error } = resolveSessionModelSelector(selector, runtime.session, runtime.settings);
	if (error || !model) return error ?? msg("slash.mode.modelMissing", { selector });
	if (!runtime.session.modelRegistry.hasConfiguredAuth(model)) {
		return msg("slash.mode.modelAuth", { model: `${model.provider}/${model.id}` });
	}
	return { model, thinkingLevel };
}

async function outputCurrentModel(runtime: SlashCommandRuntime): Promise<void> {
	const model = runtime.session.model;
	if (!model) return runtime.output(msg("slash.mode.noSelection"));
	const preferred = runtime.session.preferredModel;
	const standIn = preferred
		? msg("slash.mode.standIn", { detail: describePreferredModel(preferred, Date.now()) })
		: "";
	await runtime.output(msg("slash.mode.selected", { model: `${model.provider}/${model.id}`, standIn }));
}

/** Apply a model change, report it, and notify the host; failures are reported as `<failure>: <error>`. */
async function changeModel(
	runtime: SlashCommandRuntime,
	failure: "slash.mode.setFailed" | "slash.mode.switchFailed",
	apply: () => Promise<string>,
): Promise<SlashCommandResult> {
	try {
		await runtime.output(await apply());
		await runtime.notifyTitleChanged?.();
		await runtime.notifyConfigChanged?.();
	} catch (err) {
		return usage(msg(failure, { error: errorMessage(err) }), runtime);
	}
}

function modelAutocompleteDescription(runtime: TuiSlashCommandRuntime): string {
	const model = runtime.ctx.viewSession.model;
	return model ? t("slash.model.active", { provider: model.provider, model: model.id }) : t("slash.model.none");
}

/**
 * Why a text-mode host cannot enter plan mode now, or `undefined` when it can.
 *
 * @param session the session that would enter plan mode
 * @returns the refusal shown to the user, if any
 */
function planModeRefusal(
	session: Pick<AgentSession, "settings" | "restrictToolNames" | "getGoalModeState" | "planYoloConfigured">,
): string | undefined {
	if (!cfgPlanEnabled.get(session.settings)) return msg("slash.mode.planDisabled");
	// `--plan-yolo` approves its own plan; explicit plan mode would lose its approval to it.
	if (session.planYoloConfigured) return msg("approval.plan.yoloConflict");
	// Plan mode ends with `propose`, which a --no-tools session does not register.
	if (session.restrictToolNames) return msg("slash.mode.planNoTools");
	if (session.getGoalModeState()) return msg("slash.mode.exitGoal");
	return undefined;
}

/** TUI handler for a mode command that takes its whole draft as the mode's prompt. */
function draftModeHandler(
	run: (
		ctx: InteractiveModeContext,
		prompt: string | undefined,
		input: TuiSlashCommandRuntime["input"],
	) => Promise<boolean>,
): SlashCommandSpec["handleTui"] {
	return (command, runtime) =>
		runWithDetachedDraft(command, runtime, () => {
			const input = runtime.input;
			const richText = stripDraftPrefix(input?.richText, command.text.length - command.args.length);
			return run(runtime.ctx, command.args || undefined, input && { ...input, richText });
		});
}

/** Whether the session runs on the Ultrafast tier (`ultra`) or on Fast without Ultrafast, as `/fast` and `/ultrafast` report it. */
function speedTierEnabled(
	session: { isUltrafastModeEnabled(): boolean; isFastModeEnabled(): boolean },
	ultra: boolean,
): boolean {
	return ultra ? session.isUltrafastModeEnabled() : !session.isUltrafastModeEnabled() && session.isFastModeEnabled();
}

const completeToggle = buildArgumentCompletions([
	{
		name: "on",
		get description() {
			return t("slash.toggle.on");
		},
	},
	{
		name: "off",
		get description() {
			return t("slash.toggle.off");
		},
	},
]);

function speedUsage(name: string) {
	return () => msg("slash.mode.speedUsage", { name });
}

/** Fast and Ultrafast toggle their own tier; the legacy `/fast ultra` always enables Ultrafast. */
function speedToggle(name: "fast" | "ultrafast", description: string): SlashCommandSpec {
	const label = name === "ultrafast" ? "Ultrafast" : "Fast";
	return {
		name,
		inline: true,
		inlineArgumentCompleter: () => completeToggle,
		icon: name === "ultrafast" ? "rocket" : "fast",
		description,
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			const session = runtime.ctx.viewSession;
			if (session.model && !realizesServiceTierSetting(MODEL_SPEED_TIERS[name], session.model)) {
				return t("slash.speed.unsupported", { label, model: session.model.id });
			}
			if (!isLocalAgentSession(session)) return undefined;
			return speedTierEnabled(session, name === "ultrafast")
				? t("slash.speed.on", { label })
				: t("slash.speed.off", { label });
		},
		...replyHandlers(
			speedUsage(name),
			(args, session) => {
				const arg = args.toLowerCase();
				const legacyUltra = name === "fast" && arg === "ultra";
				const ultra = name === "ultrafast" || legacyUltra;
				const tier = legacyUltra ? "Ultrafast" : label;
				const model = session.model;
				const enabled = speedTierEnabled(session, ultra);
				const enable = toggleTarget(legacyUltra ? "on" : arg, enabled);
				if (enable === undefined) return undefined;
				const applied = ultra
					? (!enable && (!model || serviceTierFamily(model) !== "openai")) || session.setUltrafastMode(enable)
					: session.setFastMode(enable);
				if (!applied) {
					let error = msg("slash.mode.speedUnavailable", {
						tier,
						model: model?.id ?? msg("slash.mode.currentModel"),
					});
					if (ultra && model && realizesServiceTierSetting("priority", model)) {
						error += msg(session.isFastModeActive() ? "slash.mode.fastAlready" : "slash.mode.fastHint");
					}
					return { error };
				}
				if (ultra && enable && model && session.effectiveServiceTier(model) === "priority") {
					return { result: msg("slash.mode.fastFallback", { model: model.id }) };
				}
				return msg(enable ? "slash.mode.speedOn" : "slash.mode.speedOff", { tier });
			},
			feedback.state,
		),
	};
}

/**
 * `/slow [on|off]` for the active model: the `flex` service tier on
 * OpenAI/Google, subscription low priority (`providers.anthropic.slowMode`
 * `auto`/`off`) on Anthropic. Bare invocation toggles.
 */
function runSlowCommand(args: string, session: AgentSession): string | undefined {
	const enable = toggleTarget(args.toLowerCase(), session.isSlowModeEnabled());
	if (enable === undefined) return undefined;
	const anthropic = session.model?.provider === "anthropic";
	if (!session.setSlowMode(enable)) {
		return msg("slash.mode.slow.unsupported");
	}
	if (!session.isSlowModeEnabled()) {
		return anthropic ? msg("slash.mode.slow.claudeOff") : msg("slash.mode.slow.off");
	}
	if (!anthropic) return msg("slash.mode.slow.flex");
	const resetsAtSec = session.getAnthropicSlowModeLane()?.activeResetsAtSec();
	return resetsAtSec !== undefined
		? msg("slash.mode.slow.until", { clock: formatSlowModeResetClock(resetsAtSec) })
		: msg("slash.mode.slow.claudeOn");
}

/** Tools the ratchet loop needs: the eval kernel hosts `ratchet()`, `task` runs its analyzer. */
const RATCHET_REQUIRED_TOOLS = ["eval", "task"] as const;

/**
 * Arm `/ratchet`: enable the ratchet prelude for this session (override, never persisted) and
 * render the kickoff prompt carrying the user's request as data.
 */
function prepareRatchet(session: AgentSession, request: string): { kickoff: string } | { error: string } {
	const tools = session.getEnabledToolNames();
	const missing = RATCHET_REQUIRED_TOOLS.filter(tool => !tools.includes(tool));
	if (missing.length > 0) {
		return { error: msg("slash.mode.ratchetTools", { tools: missing.join(msg("slash.mode.toolJoin")) }) };
	}
	const previous = cfgRatchetEnabled.get(session.settings);
	if (!previous) cfgRatchetEnabled.override(session.settings, true);
	if (!session.getEvalPreludes().some(definition => definition.name === "ratchet")) {
		if (!previous) cfgRatchetEnabled.override(session.settings, previous);
		return { error: msg("slash.mode.ratchetUnavailable") };
	}
	return { kickoff: prompt.render(ratchetKickoffPrompt, { request: request.trim() || undefined, tools }).trim() };
}

function shortDetail(value: string, limit = 48): string {
	const singleLine = value.replace(/\s+/g, " ").trim();
	return singleLine.length <= limit ? singleLine : `${singleLine.slice(0, limit - 1)}…`;
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const SAMPLING_PARAMETERS = [
	{
		name: "temperature",
		key: "temperature",
		description: "a finite non-negative number",
		accepts: value => Number.isFinite(value) && value >= 0,
	},
	{ name: "top_p", key: "topP", description: "a number from 0 to 1", accepts: value => value >= 0 && value <= 1 },
	{
		name: "top_k",
		key: "topK",
		description: "a non-negative integer",
		accepts: value => Number.isSafeInteger(value) && value >= 0,
	},
] satisfies ReadonlyArray<{
	name: string;
	key: SamplingParameter;
	description: string;
	accepts: (value: number) => boolean;
}>;

function skillfulHandlers(detailed: boolean) {
	return replyHandlers("Usage: /skillful [on|off|status]", async (args, session) => {
		const arg = args.trim().toLowerCase();
		if (arg === "status") {
			const enabled = cfgSkillful.get(session.settings);
			if (detailed) return msg(enabled ? "slash.mode.skillsDetailOn" : "slash.mode.skillsDetailOff");
			return msg(enabled ? "slash.mode.skillsOn" : "slash.mode.skillsOff");
		}
		let enabled: boolean;
		if (arg === "on" || arg === "off") enabled = await session.setSkillful(arg === "on");
		else if (!arg || arg === "toggle") enabled = await session.toggleSkillful();
		else return undefined;
		return msg(enabled ? "slash.mode.skillsEnabled" : "slash.mode.skillsDisabled");
	});
}

export const BUILTIN_MODE_SLASH_COMMANDS: ReadonlyArray<SlashCommandSpec> = [
	{
		name: "security",
		icon: "shield",
		description: "Plan, run, inspect, import, and compare OMP-native security scans",
		allowArgs: true,
		acpInputHint: "<plan|scan|status|cancel|scans|show|import|export|validate|compare|disposition>",
		subcommands: subcommands({
			plan: "Create an immutable security scan plan",
			scan: "Start a planned or newly planned native scan",
			status: "Show native scan operation status",
			cancel: "Cancel a running native scan",
			scans: "List stored project security scans",
			show: "Render a scan or security:// resource",
			import: "Import SARIF or a Codex Security bundle",
			export: "Export a canonical bundle, SARIF, or report",
			validate: "Validate one finding with OMP-native tools",
			compare: "Compare finding lineage across two scans",
			disposition: "Set a finding disposition with rationale",
		}),
		handle: handleSecurityCommand,
	},
	{
		name: "language",
		icon: "settings",
		description: "Choose the interface language or reload language packs",
		allowArgs: true,
		allowFileArgs: false,
		inlineHint: "[auto|en-US|zh-Hans|<locale>|reload]",
		handleTui: thenClear((ctx, command) => languageCommand(ctx, command.args)),
	},
	{
		name: "settings",
		inline: true,
		icon: "settings",
		description: "Open settings menu",
		handleTui: thenClear(ctx => ctx.showSettingsSelector()),
	},
	{
		name: "setup",
		aliases: ["providers"],
		icon: "gear",
		description: "Open provider setup",
		allowArgs: true,
		subcommands: subcommands({
			providers: "Configure sign-in and web search providers",
		}),
		handleTui: thenClear(async (ctx, command) => {
			const args = command.args.trim().toLowerCase();
			if (args === "" || args === "providers") await ctx.showProviderSetup();
			else ctx.showWarning(msg("slash.mode.setupUsage", { name: command.name }));
		}),
	},
	{
		name: "plan",
		icon: "plan",
		description: "Toggle plan mode (agent plans before executing)",
		inlineHint: "[prompt]",
		acpInputHint: "[on|off|prompt]",
		hostFeature: "plan",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (!cfgPlanEnabled.get(runtime.ctx.settings)) return t("slash.plan.disabled");
			if (runtime.ctx.planModeEnabled) {
				const planFile = runtime.ctx.planModePlanFilePath;
				return t("slash.plan.on", { file: planFile ? ` (${path.basename(planFile)})` : "" });
			}
			if (runtime.ctx.vibeModeEnabled) return t("slash.plan.blocked.Vibe");
			if (runtime.ctx.preciseModeEnabled) return t("slash.plan.blocked.Precise");
			if (runtime.ctx.goalModeEnabled || runtime.ctx.goalModePaused) return t("slash.plan.blocked.Goal");
			return t("slash.plan.off");
		},
		handle: async (command, runtime) => {
			const { session, setPlanMode } = runtime;
			if (!setPlanMode) return usage(msg("slash.mode.planUnavailable"), runtime);

			// `on` and `off` set the mode, so a repeated request never flips it back; a bare `/plan` toggles.
			const args = command.args.trim();
			const verb = args.toLowerCase();
			const planning = session.getPlanModeState()?.enabled === true;
			let enable = true;
			if (verb === "off") enable = false;
			else if (args === "") enable = !planning;

			// Entering checks what the TUI checks; leaving works unless `--plan-yolo` owns the plan mode.
			if (enable && !planning) {
				const refusal = planModeRefusal(session);
				if (refusal) return usage(refusal, runtime);
				await setPlanMode(true);
			} else if (!enable && planning) {
				// `--plan-yolo` leaves plan mode on its own approval and restores the tools it saved.
				if (session.planYoloConfigured) return usage(msg("approval.plan.yoloConflict"), runtime);
				await setPlanMode(false);
			}

			// `/plan <task>` plans that task once plan mode is on.
			if (args !== "" && verb !== "on" && verb !== "off") return { prompt: args };
			await runtime.output(msg(enable ? "slash.mode.planOn" : "slash.mode.planOff"));
		},
		handleTui: draftModeHandler((ctx, prompt, input) => ctx.handlePlanModeCommand(prompt, input)),
	},
	{
		name: "plan-review",
		icon: "plan",
		description: "Re-open the plan review for the latest plan (plan mode only)",
		getTuiAutocompleteDescription: runtime =>
			runtime.ctx.planModeEnabled ? t("slash.review.ready") : t("slash.review.inactive"),
		handleTui: thenClear(ctx => ctx.openPlanReview()),
	},
	{
		name: "vibe",
		icon: "wave",
		description: "Toggle vibe mode (direct persistent fast/good worker sessions; read-only toolset)",
		inlineHint: "[prompt]",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (runtime.ctx.vibeModeEnabled) return t("slash.vibe.on");
			if (runtime.ctx.planModeEnabled) return t("slash.vibe.blocked.Plan");
			if (runtime.ctx.preciseModeEnabled) return t("slash.vibe.blocked.Precise");
			if (runtime.ctx.goalModeEnabled || runtime.ctx.goalModePaused) return t("slash.vibe.blocked.Goal");
			return t("slash.vibe.off");
		},
		handleTui: draftModeHandler((ctx, prompt, input) => ctx.handleVibeModeCommand(prompt, input)),
	},
	{
		name: "precise",
		icon: "precise",
		description: "Toggle precise mode (auto-continues when Jev detects cut corners)",
		inlineHint: "[prompt]",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (runtime.ctx.preciseModeEnabled) return t("slash.precise.on");
			if (runtime.ctx.planModeEnabled) return t("slash.precise.blocked.Plan");
			if (runtime.ctx.vibeModeEnabled) return t("slash.precise.blocked.Vibe");
			if (runtime.ctx.goalModeEnabled || runtime.ctx.goalModePaused) return t("slash.precise.blocked.Goal");
			return t("slash.precise.off");
		},
		handleTui: draftModeHandler((ctx, prompt, input) => ctx.handlePreciseModeCommand(prompt, input)),
	},
	{
		name: "goal",
		icon: "goal",
		description: "Toggle goal mode (persistent autonomous objective for this session)",
		subcommands: subcommands({
			set: ["Set or replace the goal", "<objective>"],
			show: "Show current goal details",
			pause: "Pause the current goal",
			resume: "Resume a paused goal",
			drop: "Drop the current goal",
			budget: ["Adjust the token budget", "<N|off>"],
		}),
		inlineHint: "[objective]",
		allowArgs: true,
		hostFeature: "goal",
		getTuiAutocompleteDescription: runtime => {
			if (!cfgGoalEnabled.get(runtime.ctx.settings)) return t("slash.goal.disabled");
			if (runtime.ctx.planModeEnabled) return t("slash.goal.blocked.Plan");
			if (runtime.ctx.vibeModeEnabled) return t("slash.goal.blocked.Vibe");
			if (runtime.ctx.preciseModeEnabled) return t("slash.goal.blocked.Precise");
			const state = runtime.ctx.session.getGoalModeState();
			return state
				? t("slash.goal.active", {
						status: t(`slash.goal.status.${state.goal.status}`),
						objective: shortDetail(state.goal.objective),
					})
				: t("slash.goal.off");
		},
		// Hosts with a goal controller (RPC) own the goal; the handler reports and forwards the first turn's prompt.
		handle: async (command, runtime) => {
			if (!runtime.runGoalCommand) return usage(msg("slash.mode.goalUnavailable"), runtime);
			let result: GoalCommandResult;
			try {
				result = await runtime.runGoalCommand(command.args);
			} catch (error) {
				return usage(errorMessage(error), runtime);
			}
			if (result.message) await runtime.output(result.message);
			if (result.prompt) return { prompt: result.prompt };
		},
		handleTui: draftModeHandler((ctx, prompt, input) => ctx.handleGoalModeCommand(prompt, input)),
	},
	{
		name: "guided-goal",
		icon: "compass",
		description: "Have the agent interview you in chat, then set up goal mode",
		inlineHint: "[rough objective]",
		allowArgs: true,
		hostFeature: "goal",
		// The host exposes the goal tool; the kickoff then runs as the prompt, as `/ratchet` does.
		handle: async (command, runtime) => {
			if (!runtime.startGuidedGoal) return usage(msg("slash.mode.goalUnavailable"), runtime);
			try {
				return { prompt: await runtime.startGuidedGoal(command.args) };
			} catch (error) {
				return usage(errorMessage(error), runtime);
			}
		},
		handleTui: draftModeHandler((ctx, prompt, input) => ctx.handleGuidedGoalCommand(prompt, input)),
	},
	{
		name: "loop",
		icon: "loop",
		get description() {
			return `Toggle loop mode. While enabled, the next prompt you send re-submits after every yield. Bound it with a count/duration, or gate it with \`--until '<cmd>'\` / \`--while '<cmd>'\` — the command's exit status decides whether the next iteration runs. ${formatKeyHint("escape")} suspends the ongoing loop. While a loop runs, typed messages steer it once; /loop <prompt> replaces its prompt and a bare /loop disables it.`;
		},
		acpDescription:
			"Toggle loop mode: re-send the next prompt after every yield, bounded by a count or duration or gated by a --while/--until command. Abort pauses the loop; /loop off ends it.",
		inlineHint: "[count|duration] [--while|--until '<cmd>'] [prompt]",
		acpInputHint: "[off] [count|duration] [--while|--until '<cmd>'] [prompt]",
		hostFeature: "loop",
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			if (!runtime.ctx.loopModeEnabled) return t("slash.loop.off");
			if (runtime.ctx.loopModePaused) return t("slash.loop.paused");
			const bounds = [
				runtime.ctx.loopLimit ? describeLoopLimitRuntime(runtime.ctx.loopLimit) : undefined,
				runtime.ctx.loopCondition ? describeLoopCondition(runtime.ctx.loopCondition) : undefined,
			].filter((part): part is string => part !== undefined);
			if (bounds.length > 0) return t("slash.loop.bounds", { bounds: bounds.join(", ") });
			if (runtime.ctx.loopPrompt) return t("slash.loop.repeating");
			return t("slash.loop.waiting");
		},
		// Hosts that run loops (RPC) own their state; the handler only reports and forwards the first prompt.
		handle: async (command, runtime) => {
			if (!runtime.runLoopCommand) return usage(msg("slash.mode.loopUnavailable"), runtime);
			const result = runtime.runLoopCommand(command.args);
			if ("error" in result) return usage(result.error, runtime);
			if (result.message) await runtime.output(result.message);
			if (result.prompt) return { prompt: result.prompt };
		},
		handleTui: async (command, runtime) => {
			const prompt = await runtime.ctx.handleLoopCommand(command.args);
			clearSubmittedText(runtime);
			// Surface any inline prompt so the dispatcher returns it and the normal
			// submit flow runs the first loop iteration (recording it as the loop prompt).
			if (prompt) return { prompt };
		},
	},
	{
		name: "queue",
		icon: "inbox",
		description: "Queue a message for after the agent yields",
		inlineHint: "<message>",
		allowArgs: true,
		handleTui: async (command, runtime) => {
			await runtime.ctx.handleQueueCommand(
				command.args,
				runtime.draftDetached ? { ...runtime.input, text: command.text } : undefined,
			);
		},
	},
	{
		name: "model",
		inline: true,
		aliases: ["models"],
		icon: "model",
		description: "Switch model for this session",
		acpDescription: "Show current model selection",
		inlineHint: "[model]",
		allowArgs: true,
		modelArgument: true,
		getTuiAutocompleteDescription: modelAutocompleteDescription,
		handle: async (command, runtime) => {
			if (!command.args) {
				await outputCurrentModel(runtime);
				return;
			}
			const selector = command.args.trim();
			const { model: match, thinkingLevel, speed } = resolveModelSwitch(selector, runtime.session, runtime.settings);
			if (!match) {
				return usage(msg("slash.mode.acpUnknown", { selector }), runtime);
			}
			const speedError = speed && modelSpeedError(match, speed);
			if (speedError) return usage(speedError, runtime);
			return changeModel(runtime, "slash.mode.setFailed", async () => {
				await runtime.session.setModel(match, "default", { resumeRetry: true });
				if (thinkingLevel !== undefined) runtime.session.setThinkingLevel(thinkingLevel);
				if (speed) runtime.session.setModelSpeed(speed);
				return msg("slash.mode.modelSet", { model: `${match.provider}/${match.id}` });
			});
		},
		handleTui: async (command, runtime) => {
			clearSubmittedText(runtime);
			const selector = command.args.trim();
			if (selector) await switchModelTui(selector, runtime.ctx);
			else runtime.ctx.showModelSelector();
		},
	},
	{
		name: "switch",
		inline: true,
		icon: "swap",
		get description() {
			return `Switch model for this session (same as ${formatKeyHint("alt+p")}); accepts fuzzy ids, provider/id, @role, :level, :speed`;
		},
		acpDescription: "Switch model for this session only",
		acpInputHint: "[model]",
		inlineHint: "[model]",
		allowArgs: true,
		modelArgument: true,
		getTuiAutocompleteDescription: modelAutocompleteDescription,
		handle: async (command, runtime) => {
			const selector = command.args.trim();
			if (!selector) {
				await outputCurrentModel(runtime);
				return;
			}
			const { model, thinkingLevel, speed } = resolveModelSwitch(selector, runtime.session, runtime.settings);
			if (!model) return usage(msg("slash.mode.modelUnknown", { selector }), runtime);
			const speedError = speed && modelSpeedError(model, speed);
			if (speedError) return usage(speedError, runtime);
			return changeModel(runtime, "slash.mode.switchFailed", async () => {
				await runtime.session.setModelTemporary(model, thinkingLevel, { resumeRetry: true });
				if (speed) runtime.session.setModelSpeed(speed);
				return msg("slash.mode.modelTemporary", { model: formatModelString(model) });
			});
		},
		handleTui: async (command, runtime) => {
			clearSubmittedText(runtime);
			const selector = command.args.trim();
			if (selector) await switchModelTui(selector, runtime.ctx);
			else runtime.ctx.showModelSelector({ temporaryOnly: true });
		},
	},
	speedToggle("fast", "Toggle fast service (priority tier)"),
	speedToggle("ultrafast", "Toggle Ultrafast service on supported OpenAI-family models"),
	{
		name: "slow",
		inline: true,
		inlineArgumentCompleter: () => completeToggle,
		icon: "fast",
		description:
			"Toggle slow mode: flex tier on OpenAI/Google; on Anthropic, continue at low priority after the Claude session limit",
		allowArgs: true,
		...replyHandlers(speedUsage("slow"), runSlowCommand),
	},
	{
		name: "skillful",
		inline: true,
		icon: "compass",
		description: "Toggle listing available skills in the system prompt (session only)",
		acpDescription: "Toggle skill listing",
		acpInputHint: "[on|off|status]",
		subcommands: subcommands({
			on: inlineChoice("List skills in the prompt for this session"),
			off: inlineChoice("Omit the skills listing for this session"),
			status: inlineChoice("Show skill listing status"),
		}),
		allowArgs: true,
		getTuiAutocompleteDescription: runtime =>
			cfgSkillful.get(runtime.ctx.viewSession.settings) ? t("slash.skillful.on") : t("slash.skillful.off"),
		handle: skillfulHandlers(true).handle,
		handleTui: skillfulHandlers(false).handleTui,
	},
	{
		name: "text-tools",
		inline: true,
		icon: "compass",
		description: "Dangerously allow the current model to call tools by writing them as text (saved per model)",
		acpDescription: "Allow tool calls written as text (dangerous)",
		acpInputHint: "[on|off|reset|status]",
		subcommands: subcommands({
			on: inlineChoice("Dangerous: run calls this model writes as text, injected ones included"),
			off: inlineChoice("Refuse them without notices"),
			reset: inlineChoice("Forget what is saved for this model"),
			status: inlineChoice("Show whether they run"),
		}),
		allowArgs: true,
		...replyHandlers("Usage: /text-tools [on|off|reset|status]", async (args, session) => {
			const arg = args.trim().toLowerCase();
			const model = session.model;
			if (!model) return { error: msg("security.textTools.noModel") };
			const consent = session.textToolCallConsent;
			if (arg === "on" && hasKnownNativeToolCalls(model)) return { error: consent.status(model, true) };
			if (arg === "on" || arg === "off" || arg === "reset") {
				consent.set(model, arg === "reset" ? undefined : arg === "on");
				// An in-band dialect carries the tools in the prompt.
				if (session.agent.configuredDialect(model) !== undefined) await session.forceHeadFold();
			} else if (arg && arg !== "status") return undefined;
			return { result: consent.status(model, true) };
		}),
	},
	{
		name: "extended-context",
		inline: true,
		icon: "expand",
		description: "Toggle extended context windows for this session",
		acpDescription: "Toggle extended context",
		acpInputHint: "[on|off|status]",
		subcommands: subcommands({
			on: inlineChoice("Enable larger context windows"),
			off: inlineChoice("Use default or standard-pricing context windows"),
			status: inlineChoice("Show extended context status"),
		}),
		allowArgs: true,
		getTuiAutocompleteDescription: runtime =>
			cfgExtendedContext.get(runtime.ctx.viewSession.settings) ? t("slash.extended.on") : t("slash.extended.off"),
		...replyHandlers("Usage: /extended-context [on|off|status]", (args, _session, settings) => {
			const arg = args.trim().toLowerCase();
			const current = cfgExtendedContext.get(settings);
			if (arg === "status") return msg(current ? "slash.mode.extendedOn" : "slash.mode.extendedOff");
			const enabled = toggleTarget(arg === "toggle" ? "" : arg, current);
			if (enabled === undefined) return undefined;
			// Session-scoped override: a persisted write would resize every running instance's window.
			cfgExtendedContext.override(settings, enabled);
			return msg(enabled ? "slash.mode.extendedEnabled" : "slash.mode.extendedDisabled");
		}),
	},
	{
		name: "computer",
		inline: true,
		inlineArgumentCompleter: () => completeToggle,
		icon: "computer",
		description: "Toggle computer use for this session",
		allowArgs: true,
		// Session-scoped override, never persisted; the session's setting listener reconciles
		// the prompt without a mid-session cache-busting rebuild.
		handle: replyHandlers(speedUsage("computer"), (args, session) => {
			const enable = toggleTarget(args.toLowerCase(), cfgComputerEnabled.get(session.settings));
			if (enable === undefined) return undefined;
			if (!switchPrelude(session, COMPUTER_PRELUDE, enable)) return msg("security.computer.unavailable");
			return msg(enable ? "security.computer.enabled" : "security.computer.disabled");
		}).handle,
	},
	{
		name: "ratchet",
		icon: "loop",
		description: "Build (or reuse) an eval for an LLM flow, then hillclimb it unattended",
		inlineHint: "[flow and goal]",
		allowArgs: true,
		handle: (command, runtime) => {
			const armed = prepareRatchet(runtime.session, command.args);
			if ("error" in armed) return usage(armed.error, runtime);
			return { prompt: armed.kickoff };
		},
		handleTui: async (command, runtime) => {
			const { session } = runtime.ctx;
			const armed = prepareRatchet(session, command.args);
			clearSubmittedText(runtime);
			if ("error" in armed) {
				runtime.ctx.showWarning(armed.error);
				return;
			}
			// Same delivery as /guided-goal: the kickoff is a hidden developer message queued behind
			// any in-flight run; the agent's batched `ask` is the first thing the user sees.
			const images = runtime.input?.images?.length ? runtime.input.images : undefined;
			if (session.isStreaming) {
				await session.followUp(armed.kickoff, images, { synthetic: true });
				return;
			}
			try {
				await session.prompt(armed.kickoff, images ? { synthetic: true, images } : { synthetic: true });
			} catch (error) {
				if (!(error instanceof AgentBusyError)) throw error;
				await session.followUp(armed.kickoff, images, { synthetic: true });
			}
		},
	},
	{
		name: "prewalk",
		icon: "prewalk",
		description: "Arm, restart, or cancel a one-shot model handoff",
		allowArgs: true,
		allowFileArgs: false,
		acpDescription: "Arm, restart, or cancel prewalk",
		acpInputHint: "[into] | restart [from] [into] | off",
		subcommands: subcommands({
			restart: [
				"Return to the planning model and re-arm the handoff (default prewalk.from → prewalk.into)",
				"[from] [into]",
			],
			off: "Cancel this session's handoff without changing the active model",
		}),
		handle: async (command, runtime) => {
			const [verb, ...rest] = command.args.trim().split(/\s+/).filter(Boolean);
			const keyword = verb?.toLowerCase();
			const restart = keyword === "restart";
			const off = keyword === "off";
			const args = restart || off ? rest : verb ? [verb, ...rest] : [];
			if (args.length > (restart ? 2 : off ? 0 : 1)) {
				return usage("Usage: /prewalk [into] | restart [from] [into] | off", runtime);
			}
			const { session } = runtime;
			if (off) {
				const armed = session.getPrewalkState() !== undefined;
				session.disarmPrewalk();
				await runtime.output(msg(armed ? "slash.mode.prewalk.off" : "slash.mode.prewalk.alreadyOff"));
				return;
			}
			const into = (restart ? args[1] : args[0]) ?? cfgPrewalkInto.get(runtime.settings);
			const target = resolveAuthedModel(into, runtime);
			if (typeof target === "string") return usage(target, runtime);
			if (!restart) {
				if (session.armPrewalk(target.model, target.thinkingLevel)) {
					await runtime.output(
						msg("slash.mode.prewalk.on", { model: `${target.model.provider}/${target.model.id}` }),
					);
				}
				return;
			}
			const from = args[0] ?? cfgPrewalkFrom.get(runtime.settings);
			const source = resolveAuthedModel(from, runtime);
			if (typeof source === "string") return usage(source, runtime);
			const result = await session.restartPrewalk(
				source.model,
				source.thinkingLevel,
				target.model,
				target.thinkingLevel,
			);
			if (result === "rejected") return;
			const sourceLabel = `${from} (${source.model.provider}/${source.model.id})`;
			const targetLabel = `${into} (${target.model.provider}/${target.model.id})`;
			await runtime.output(
				result === "armed"
					? msg("slash.mode.prewalk.restarted", { sourceLabel, targetLabel })
					: msg("slash.mode.prewalk.reset", { sourceLabel, into }),
			);
		},
	},
	{
		name: "modelpreset",
		icon: "model",
		description: "Save and switch model presets (role models + thinking level)",
		acpDescription: "Manage model presets",
		acpInputHint: "[list|save|switch|clear|delete] [name]",
		inlineHint: "[save|switch|clear|delete|list] [name]",
		subcommands: subcommands({
			list: "List saved presets",
			save: ["Save the current role models and thinking level", "<name>"],
			switch: ["Apply a saved preset", "<name>"],
			clear: "Leave the current preset for the configured role models",
			delete: ["Delete a saved preset", "<name>"],
		}),
		allowArgs: true,
		getTuiAutocompleteDescription: runtime => {
			const count = getModelPresetNames(runtime.ctx.settings).length;
			return count > 0 ? t("slash.presets.saved", { count }) : t("slash.presets.none");
		},
		handle: async (command, runtime) => {
			const outcome = await runPresetsCommand(command.args, runtime.settings, runtime.session);
			if (outcome.usage) return usage(outcome.message, runtime);
			await runtime.output(outcome.message);
			if (outcome.switched) await runtime.notifyTitleChanged?.();
			if (outcome.changedConfig) await runtime.notifyConfigChanged?.();
		},
		handleTui: async (command, runtime) => {
			clearSubmittedText(runtime);
			const { ctx } = runtime;
			let args = command.args;
			if (!args.trim()) {
				const names = getModelPresetNames(ctx.settings);
				if (names.length === 0) {
					ctx.showStatus(msg("slash.mode.preset.none"));
					return;
				}
				const active = findActiveModelPreset(ctx.settings);
				const choices = names.map(name => ({ label: name, command: `switch ${name}` }));
				if (ctx.settings.sessionModelPreset)
					choices.push({ label: msg("slash.mode.preset.clear"), command: "clear" });
				const menu = bindChoiceLabels(choices);
				// Opens on the preset in use; typing filters, as in the other pickers.
				const picked = await ctx.showHookSelector(
					msg("slash.mode.preset.pick"),
					menu.labels,
					{
						initialIndex: active === undefined ? undefined : Math.max(0, names.indexOf(active)),
						searchable: true,
					},
					{ kind: "user" },
				);
				const action = menu.resolve(picked);
				if (!action) return;
				args = action.command;
			}
			const outcome = await runPresetsCommand(args, ctx.settings, ctx.session);
			if (outcome.switched) {
				ctx.statusLine.refresh();
				ctx.updateEditorBorderColor();
			}
			if (outcome.failed || outcome.usage || outcome.shadowed) ctx.showWarning(outcome.message);
			else ctx.showStatus(outcome.message, outcome.changedConfig ? feedback.state : undefined);
		},
	},
	{
		name: "sampling",
		inline: true,
		icon: "gauge",
		description: "Show or set sampling overrides for this session (provider support varies)",
		inlineHint: "[parameter] [value|default]",
		allowArgs: true,
		subcommandOptional: true,
		subcommands: SAMPLING_PARAMETERS.map(({ name, description }) => ({
			name,
			description,
			usage: "[value|default]",
			inline: true,
		})),
		handle: async (command, runtime) => {
			const { verb, rest } = parseSubcommand(command.args);
			const { session } = runtime;
			if (!verb) {
				await runtime.output(
					SAMPLING_PARAMETERS.map(({ name, key }) => formatSamplingParameter(name, session.agent[key])).join(", "),
				);
				return;
			}
			const parameter = SAMPLING_PARAMETERS.find(({ name }) => name === verb);
			if (!parameter) return usage("Usage: /sampling [temperature|top_p|top_k] [value|default]", runtime);

			if (rest) {
				if (rest.toLowerCase() === "default") {
					await session.setSamplingOverride(parameter.key, undefined);
				} else {
					const value = Number(rest);
					if (!DECIMAL.test(rest) || !parameter.accepts(value)) {
						return usage(msg(`slash.mode.sampling.${parameter.key}`), runtime);
					}
					await session.setSamplingOverride(parameter.key, value);
				}
			}
			await runtime.output(formatSamplingParameter(parameter.name, session.agent[parameter.key]));
		},
	},
	{
		name: "dose",
		icon: "gauge",
		description: "Dose the model's neurons for this session, by preset or like L43N1087+0.2",
		inlineHint: "[preset[*scale] | L<layer>N<neuron>±<dose> ... | off]",
		allowArgs: true,
		handle: async (command, runtime) => {
			const { session } = runtime;
			const { model } = session;
			const args = command.args.trim();
			if (args.toLowerCase() === "off") {
				await session.setDoses(undefined);
				await runtime.output(msg("slash.mode.dose.off"));
				return;
			}
			if (!model?.supportsDoses) {
				return usage(
					model?.name !== undefined
						? msg("slash.mode.dose.unsupported", { model: model.name })
						: msg("slash.mode.dose.noModel"),
					runtime,
				);
			}
			const presets = dosePresets(model);
			if (args) {
				const parsed = parseDoses(args, presets, true);
				if ("error" in parsed) return usage(parsed.error, runtime);
				await session.setDoses({ modelId: model.id, neurons: parsed.neurons });
			}
			const { doses } = session;
			await runtime.output(
				doses?.modelId === model.id
					? msg("slash.mode.dose.active", { doses: formatDoses(doses.neurons) })
					: msg("slash.mode.dose.none", { presets: Object.keys(presets).join(", ") }),
			);
		},
	},
	{
		name: "effort",
		inline: true,
		inlineArgumentCompleter: buildEffortArgumentCompletions,
		icon: "gauge",
		get description() {
			return `Set reasoning effort (thinking level, intelligence) for this session; ${formatKeyHint("shift+tab")} cycles levels`;
		},
		acpDescription: "Set or show reasoning effort (thinking level, intelligence)",
		acpInputHint: "[level]",
		inlineHint: "[level]",
		allowArgs: true,
		subcommands: CLI_THINKING_LEVELS.map(level => ({
			name: level,
			description: getConfiguredThinkingLevelMetadata(level).description,
		})),
		getTuiAutocompleteDescription: runtime =>
			t("slash.thinking", { level: runtime.ctx.viewSession.configuredThinkingLevel() ?? t("slash.default") }),
		handle: async (command, runtime) => {
			const session = runtime.session;
			if (!command.args.trim()) {
				await runtime.output(
					session.model?.reasoning
						? msg("slash.mode.thinkingStatus", {
								level: session.configuredThinkingLevel() ?? msg("slash.mode.thinkingDefault"),
								levels: session.getAvailableEffortSelectors().join(", "),
							})
						: noThinkingMessage(session, true),
				);
				return;
			}
			const resolved = resolveThinkingArgument(session, command.args, true);
			if ("error" in resolved) return usage(resolved.error, runtime);
			session.setThinkingLevel(resolved.level);
			await runtime.output(msg("slash.mode.thinkingSet", { level: resolved.level }));
			// `setThinkingLevel` emits `thinking_level_changed`, which hosts with a
			// session-lifetime subscription (ACP) already turn into a config push.
			await runtime.notifyConfigChanged?.({ handledBySessionEvent: true });
		},
		handleTui: (command, runtime) => {
			clearSubmittedText(runtime);
			const { ctx } = runtime;
			const session = ctx.viewSession;
			if (!command.args.trim()) {
				if (session.model?.reasoning) ctx.showThinkingSelector();
				else ctx.showStatus(noThinkingMessage(session, true));
				return;
			}
			const resolved = resolveThinkingArgument(session, command.args, true);
			if ("error" in resolved) {
				ctx.showError(resolved.error);
				return;
			}
			// thinking_level_changed refreshes the status line and editor border.
			session.setThinkingLevel(resolved.level);
			ctx.showStatus(msg("slash.mode.effort.set", { level: resolved.level }), feedback.state);
		},
	},
];

function formatSamplingParameter(name: string, value: number | undefined): string {
	return `${name}: ${value ?? msg("slash.mode.sampling.default")}`;
}

interface PresetsCommandOutcome {
	message: string;
	shadowed?: boolean;
	usage?: boolean;
	failed?: boolean;
	switched?: boolean;
	changedConfig?: boolean;
}

/** Shared by the ACP and TUI handlers of `/modelpreset`; `args` is everything after the command name. */
async function runPresetsCommand(
	args: string,
	settings: Settings,
	session: ModelPresetSession,
): Promise<PresetsCommandOutcome> {
	const [sub = "list", ...rest] = args.trim().split(/\s+/).filter(Boolean);
	const name = rest.join(" ");
	if (sub === "list") {
		const names = getModelPresetNames(settings);
		return {
			message:
				names.length > 0
					? msg("slash.mode.preset.list", { names: names.join(", ") })
					: msg("slash.mode.preset.none"),
		};
	}
	if (sub === "clear") {
		if (name) return { message: msg("slash.mode.preset.usageClear"), usage: true };
		const result = await applyModelPreset(settings, session, undefined);
		return {
			message: formatModelPresetSwitch(undefined, result, true),
			failed: result.kind !== "switched",
			switched: result.kind === "switched",
			changedConfig: result.kind === "switched" || result.kind === "failed",
		};
	}
	if (sub !== "save" && sub !== "switch" && sub !== "delete") {
		return {
			message: msg("slash.mode.preset.usage"),
			usage: true,
		};
	}
	if (!name) return { message: msg("slash.mode.preset.usageNamed", { sub }), usage: true };
	if (sub === "save") {
		if (!isValidModelPresetName(name)) {
			return { message: msg("slash.mode.preset.invalid", { name }), usage: true };
		}
		return { ...saveSessionModelPreset(settings, session, name, true), changedConfig: true };
	}
	if (sub === "switch") {
		const result = await applyModelPreset(settings, session, name);
		return {
			message: formatModelPresetSwitch(name, result, true),
			failed: result.kind !== "switched",
			switched: result.kind === "switched",
			changedConfig: result.kind === "switched" || result.kind === "failed",
		};
	}
	const result = deleteModelPreset(settings, name);
	if (result === "deleted") return { message: msg("slash.mode.preset.deleted", { name }), changedConfig: true };
	if (result === "project") {
		return { message: msg("slash.mode.preset.project", { name }), failed: true };
	}
	return { message: msg("slash.mode.preset.missing", { name }), failed: true };
}
