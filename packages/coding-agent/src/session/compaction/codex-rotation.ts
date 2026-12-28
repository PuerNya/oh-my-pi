import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import { createCompactionSummaryMessage, prepareCompaction } from "@oh-my-pi/pi-agent-core/compaction";
import type { Model, ProviderSessionState } from "@oh-my-pi/pi-ai";
import { countCodexInputItems, countCodexPinnedItems } from "@oh-my-pi/pi-ai/providers/codex-compatible-input";
import { codexRotationRoute, retireCodexGeneration } from "@oh-my-pi/pi-ai/providers/codex-compatible-rotation";
import { resolveCodexSessionPolicy } from "@oh-my-pi/pi-catalog/types";
import { isRecord, logger, prompt } from "@oh-my-pi/pi-utils";
import dialogueHistory from "../../prompts/session/codex-dialogue-history.md" with { type: "text" };
import { convertToLlm, isUserWrittenPrompt } from "../messages";
import { resolveModelCompactionSettings } from "../model-compaction-threshold";
import type { SessionMaintenance } from "../session-maintenance";
import type { SessionHandoff, SessionHandoffHost } from "./handoff";

function parseDialogue(text: string): { user: string; assistant: string } | undefined {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (
		!isRecord(value) ||
		typeof value.user !== "string" ||
		typeof value.assistant !== "string" ||
		!value.user.trim() ||
		!value.assistant.trim()
	)
		return undefined;
	return { user: value.user.trim(), assistant: value.assistant.trim() };
}

/** Rotation is a provider boundary, not a local /new. Only a validated shorter prefix is committed. */
export class CodexRotation {
	constructor(
		private readonly host: SessionHandoffHost,
		private readonly pool: Map<string, ProviderSessionState>,
		private readonly handoff: SessionHandoff,
		private readonly maintenance: SessionMaintenance,
		private readonly notice: (message: string) => void,
	) {}

	due(model: Model): boolean {
		if (
			model.api !== "codex-compatible-responses" ||
			!model.maxRequests ||
			!model.sessionRotationFormat ||
			model.sessionRotationFormat === "off"
		)
			return false;
		const state = this.host.sessionManager.getCodexGeneration(codexRotationRoute(model));
		return !!state && !state.retire && state.requests + (model.maxMessages ? 1 : 0) >= model.maxRequests;
	}

	async prepare(model: Model, pending: readonly AgentMessage[], signal?: AbortSignal): Promise<boolean> {
		const policy = resolveCodexSessionPolicy(model);
		if (!policy?.maxRequests || policy.sessionRotationFormat === "off") return false;
		const { sessionManager, agent } = this.host;
		const route = codexRotationRoute(model);
		const previous = sessionManager.getCodexGeneration(route);
		if (!previous || previous.retire) return false;
		const owner = this.host.sessionId();
		const history = agent.state.messages;
		const pinned = countCodexPinnedItems(model, agent.state.systemPrompt, agent.state.tools.length);
		const pendingItems = pending.length ? countCodexInputItems(model, convertToLlm([...pending], model)) : 0;
		const before = pinned + pendingItems + countCodexInputItems(model, convertToLlm(history, model));
		const over = policy.maxMessages > 0 && before > policy.maxMessages;
		// A summary on this provider can itself consume the final slot.
		if (previous.requests + (over ? 1 : 0) < policy.maxRequests) return false;
		const base = over ? policy.maxMessages : before;
		const overhead = pinned + pendingItems + (policy.sessionRotationFormat === "dialogue" ? 2 : 1);
		if (base <= overhead) return false;
		const branch = sessionManager.getModelBranch();
		const settings = resolveModelCompactionSettings(this.host.settings, model);
		const prep = prepareCompaction(branch, { ...settings, remoteEnabled: false }, model, agent.tokenizer, {
			target: Math.max(0, Math.floor(base * policy.compactionTargetRatio) - overhead),
			maximum: Math.max(0, Math.floor(base * policy.maxRetainedRatio) - overhead),
			convertToLlm: messages => convertToLlm(messages, model),
			isUserAuthored: isUserWrittenPrompt,
		});
		if (!prep) return false;
		const after =
			overhead + Number(prep.isSplitTurn) + countCodexInputItems(model, convertToLlm(prep.recentMessages, model));
		if (after >= before || (policy.maxMessages && after > policy.maxMessages)) return false;
		const prefix = prep.messagesToSummarize;
		if (prep.previousSummary && prep.previousSummaryTimestamp) {
			const at = Date.parse(prep.previousSummaryTimestamp);
			const saved = history.find(message => message.role === "compactionSummary" && message.timestamp === at);
			prefix.unshift(
				saved ??
					createCompactionSummaryMessage(prep.previousSummary, prep.tokensBefore, prep.previousSummaryTimestamp),
			);
		}
		prefix.push(...prep.turnPrefixMessages);
		const active = signal ?? new AbortController().signal;
		active.throwIfAborted();
		let summary: string | undefined;
		let dialogue: { user: string; assistant: string } | undefined;
		try {
			const text = await this.handoff.generateDocument(undefined, {
				model,
				messages: prefix,
				signal: active,
				autoTriggered: true,
				rotationFormat: policy.sessionRotationFormat,
			});
			if (text && policy.sessionRotationFormat === "dialogue") {
				dialogue = parseDialogue(text);
				if (dialogue) summary = prompt.render(dialogueHistory, dialogue);
			} else summary = text;
		} catch (error) {
			active.throwIfAborted();
			logger.warn("Codex rotation summary failed; retaining conversation", {
				provider: model.provider,
				error: String(error),
			});
		} finally {
			const served = sessionManager.getCodexGeneration(route);
			if (
				served &&
				(served.requests !== previous.requests || served.upstreamId !== previous.upstreamId) &&
				(!summary || policy.sessionRotationFormat === "newSession")
			) {
				await retireCodexGeneration(this.pool, owner, served);
			}
		}
		active.throwIfAborted();
		if (!summary || owner !== this.host.sessionId() || model !== agent.state.model) return false;
		// Usage records may have landed while summarizing; a new context boundary may not.
		const current = sessionManager.getModelBranchView();
		if (current[branch.length - 1]?.id !== branch.at(-1)?.id) return false;
		for (let index = branch.length; index < current.length; index++) {
			const entry = current[index];
			if (
				entry.type === "compaction" ||
				entry.type === "reset_boundary" ||
				(prep.emptyCodexTail && (entry.type === "message" || entry.type === "custom_message"))
			)
				return false;
		}
		const committed = await this.maintenance.commitCodexRotation(
			summary,
			prep.firstKeptEntryId,
			prep.tokensBefore,
			dialogue,
			prep.isSplitTurn,
		);
		if (committed && policy.compactionNotice)
			this.notice(`Codex ${policy.sessionRotationFormat}: ${before} → ${after} input items`);
		return committed;
	}
}
