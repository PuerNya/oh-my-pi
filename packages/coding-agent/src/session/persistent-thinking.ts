import type { Context, DeveloperMessage, Message, Model, SimpleStreamOptions } from "@oh-my-pi/pi-ai";
import { isPerCallContextMessage } from "@oh-my-pi/pi-ai/utils/block-symbols";
import { Effort } from "@oh-my-pi/pi-catalog/effort";
import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { logger, prompt } from "@oh-my-pi/pi-utils";
import persistentTemplate from "../prompts/system/persistent-thinking.md" with { type: "text" };

// Codex's bundled Persistent budget. Only the model-visible deadline renews.
const DEFAULT_BUDGET = { budgetSeconds: 86_400, refreshIntervalSeconds: 43_200 };

type Mode = Effort.Persistent | Effort.Ultra;

interface Control {
	after: number;
	role: Message["role"];
	timestamp: number;
	mode: Mode | undefined;
	deadline?: number;
	message: DeveloperMessage;
}

function matchesAnchor(control: Control, messages: Message[]): boolean {
	const source = messages[control.after - 1];
	return source?.role === control.role && source.timestamp === control.timestamp;
}

/** Tracks main-loop reasoning controls for wire replay without saving them to the transcript. */
export class PersistentThinking {
	readonly #controls: Control[] = [];
	#sessionId?: string;
	#startedAt?: number;
	#renewedAt?: number;

	constructor(private readonly options: { root: boolean; deadline?: number }) {}

	/** Project a candidate transcript without advancing the live clock or pruning its replay anchors. */
	preview(context: Context, model: Model, request: SimpleStreamOptions, runStartedAt?: number): Context {
		if (!this.#controls.length && request.reasoning !== Effort.Persistent && request.reasoning !== Effort.Ultra)
			return context;
		const snapshot = new PersistentThinking(this.options);
		snapshot.#controls.push(...this.#controls);
		snapshot.#sessionId = this.#sessionId;
		snapshot.#startedAt = this.#startedAt;
		snapshot.#renewedAt = this.#renewedAt;
		return snapshot.transform(context, model, request, runStartedAt);
	}

	/** Keep earlier control bytes in place for encrypted reasoning replay; reissue the mode after compaction. */
	transform(
		context: Context,
		model: Model,
		request: SimpleStreamOptions,
		runStartedAt?: number,
		now?: number,
	): Context {
		const controls = this.#controls;
		const requested = request.disableReasoning || request.forceReasoningOff ? undefined : request.reasoning;
		const active = requested === Effort.Persistent;
		const ultra =
			requested === Effort.Ultra &&
			this.options.root &&
			model.api === "codex-compatible-responses" &&
			context.tools?.some(tool => tool.name === "task");
		const mode = active ? Effort.Persistent : ultra ? Effort.Ultra : undefined;
		if (!mode && !controls.length) return context;
		if (this.#sessionId !== request.sessionId) {
			this.#sessionId = request.sessionId;
			this.#startedAt = undefined;
			controls.length = 0;
		}
		const supported = getSupportedEfforts(model);
		if (
			(mode && !supported.includes(mode)) ||
			(!supported.includes(Effort.Persistent) && !supported.includes(Effort.Ultra))
		) {
			controls.length = 0;
			return context;
		}

		const messages = context.messages;
		let after = messages.length;
		while (after && isPerCallContextMessage(messages[after - 1])) after--;
		const anchor = messages[after - 1];
		if (!anchor) return context;
		// Controls before a rewrite (a branch switch, a cut fork) still describe the bytes those turns sent.
		const stale = controls.findIndex(control => control.after > after || !matchesAnchor(control, messages));
		if (stale !== -1) controls.length = stale;
		if (controls.some(control => control.mode && !supported.includes(control.mode))) controls.length = 0;
		const last = controls.at(-1);
		if (!mode && !last) return context;

		now ??= Date.now();
		const start = runStartedAt ?? this.#startedAt ?? now;
		const newTurn = start !== this.#startedAt;
		if (newTurn) {
			this.#startedAt = start;
			this.#renewedAt = undefined;
		}
		let deadline: number | undefined;
		if (active && this.options.root) {
			const { budgetSeconds, refreshIntervalSeconds } = model.persistentTurnBudget ?? DEFAULT_BUDGET;
			if (refreshIntervalSeconds && now - (this.#renewedAt ?? start) >= refreshIntervalSeconds * 1000) {
				this.#renewedAt = now;
			}
			deadline = Math.min((this.#renewedAt ?? start) + budgetSeconds * 1000, this.options.deadline ?? Infinity);
		}
		const changed = mode !== last?.mode;
		const budgetChanged = active && (newTurn || deadline !== last?.deadline);
		const clockDue = active && last && after > last.after && now - last.message.timestamp >= 1000;
		if (changed || budgetChanged || clockDue) {
			const content = prompt
				.render(persistentTemplate, {
					active,
					changed,
					ultra: mode === Effort.Ultra,
					endUltra: changed && last?.mode === Effort.Ultra,
					endPersistent: changed && last?.mode === Effort.Persistent,
					now: new Date(now).toISOString(),
					deadline: deadline !== undefined && budgetChanged ? new Date(deadline).toISOString() : undefined,
				})
				.trim();
			controls.push({
				after,
				role: anchor.role,
				timestamp: anchor.timestamp,
				mode,
				deadline,
				message: { role: "developer", content, synthetic: true, timestamp: now },
			});
		}

		return { ...context, messages: this.#project(messages, messages.length, controls.length) };
	}

	/**
	 * Carry the controls over when the conversation continues under a new provider session id (a fork):
	 * its requests keep sending the controls the transcript was sent with.
	 */
	rekey(from: string | undefined, to: string | undefined): void {
		if (from !== undefined && this.#sessionId === from) this.#sessionId = to;
	}

	/** Start from `source`'s controls for a clone of its conversation running under `sessionId`. */
	inherit(source: PersistentThinking, sessionId: string): void {
		this.#controls.push(...source.#controls);
		this.#sessionId = sessionId;
	}

	/** Native compaction replays only controls inside the cut, without advancing the main loop's clock. */
	replayPrefix(messages: Message[], cut: number, model: Model): Message[] {
		const count = this.#replayCount(messages, cut - 1, model);
		return count ? this.#project(messages, cut, count) : messages.slice(0, cut);
	}

	/** Replay prior controls, then disable their instructions for the side task without touching the main clock. */
	replaySideTurn(context: Context, historyEnd: number, model: Model, sessionId: string | undefined): Context {
		if (!this.#controls.length) return context;
		if (historyEnd < 0 || sessionId === undefined || sessionId !== this.#sessionId) {
			// The request still goes out, but without the controls the main turns sent: a prompt-cache miss.
			logger.debug("Persistent controls not replayed on side request", {
				reason: historyEnd < 0 ? "no side-request boundary in context" : "controls belong to another session",
				controls: this.#controls.length,
			});
			return context;
		}
		const { messages } = context;
		const count = this.#replayCount(messages, historyEnd, model);
		if (!count) return context;
		const projected = this.#project(messages, historyEnd, count);
		const mode = this.#controls[count - 1]!.mode;
		if (mode) {
			projected.push({
				role: "developer",
				content: prompt
					.render(persistentTemplate, {
						endUltra: mode === Effort.Ultra,
						endPersistent: mode === Effort.Persistent,
					})
					.trim(),
				synthetic: true,
				timestamp: messages[historyEnd]!.timestamp,
			});
		}
		for (let index = historyEnd; index < messages.length; index++) projected.push(messages[index]!);
		return { ...context, messages: projected };
	}

	#replayCount(messages: Message[], lastAnchor: number, model: Model): number {
		if (!this.#controls.length) return 0;
		const supported = getSupportedEfforts(model);
		let count = 0;
		for (const control of this.#controls) {
			if (control.after > lastAnchor || (control.mode && !supported.includes(control.mode))) break;
			if (!matchesAnchor(control, messages)) {
				// A rewritten history (a branch switch before the next main turn) still carries the
				// controls before it, as the main turn's own validation keeps them.
				const found = messages[control.after - 1];
				logger.debug("Persistent controls replayed only up to where history diverged from the main turns", {
					index: control.after - 1,
					expected: { role: control.role, timestamp: control.timestamp },
					found: found && { role: found.role, timestamp: found.timestamp },
					replayed: count,
				});
				return count;
			}
			count++;
		}
		return count;
	}

	#project(messages: Message[], end: number, count: number): Message[] {
		const projected: Message[] = [];
		let index = 0;
		for (let i = 0; i < count; i++) {
			const control = this.#controls[i]!;
			while (index < control.after) projected.push(messages[index++]!);
			projected.push(control.message);
		}
		while (index < end) projected.push(messages[index++]!);
		return projected;
	}
}
