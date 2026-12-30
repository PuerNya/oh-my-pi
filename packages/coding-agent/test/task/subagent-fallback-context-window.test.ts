/**
 * The subagent usage gauge divides context tokens by the window of the model
 * the run is attributed to. A retry fallback moves attribution to a model with
 * a different window, and the executor's progress record has to move with it —
 * the Agent Hub renders `progress.contextWindow` (`agent-hub-projection.ts`
 * `progressMetrics`), so a stale value shows the wrong percentage for the rest
 * of the run.
 */
import { afterEach, describe, expect, it, vi } from "bun:test";
import type { Model } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { RetryProgress } from "@oh-my-pi/pi-coding-agent/session/retry-state";
import { TurnRecovery, type TurnRecoveryHost } from "@oh-my-pi/pi-coding-agent/session/turn-recovery";
import { runSubprocess } from "@oh-my-pi/pi-coding-agent/task/executor";
import {
	type SubagentProgressPayload,
	TASK_SUBAGENT_PROGRESS_CHANNEL,
} from "@oh-my-pi/pi-coding-agent/task/session-observer-registry";
import type { AgentProgress } from "@oh-my-pi/pi-coding-agent/task/task-details";
import { EventBus } from "@oh-my-pi/pi-coding-agent/utils/event-bus";
import {
	assistantStop,
	childSessionDefaults,
	executorOptions,
	mockCreateAgentSession,
	sessionEvents,
	yieldEnd,
} from "../helpers/Ucodingagen10";

function model(provider: string, id: string, contextWindow: number): Model {
	return buildModel({
		provider,
		id,
		name: id,
		api: "openai-completions",
		baseUrl: `https://${provider}.example.test`,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: 8192,
	});
}

const servedTurn = assistantStop("answered after the swap");

describe("subagent context window after a model swap", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("publishes only display facts on attach, phase change and recovery", async () => {
		const snapshots: AgentProgress[] = [];
		const { emit, subscribe } = sessionEvents();
		const waiting: RetryProgress = {
			id: "retry-1",
			target: "private-control",
			model: "sub-omp/k3-256k",
			completed: 2,
			groups: 1,
			phase: "waiting",
			deadline: Date.now() + 20000,
			source: "provider",
		};
		let publish: ((state: RetryProgress | undefined) => void) | undefined;
		const session = {
			...childSessionDefaults(["yield"]),
			model: model("sub-omp", "k3-256k", 256_000),
			subscribe,
			retryProgress: waiting,
			retrySummary: { id: waiting.id, model: waiting.model, completed: 3, groups: 1, outcome: "recovered" as const },
			subscribeRetryProgress(listener: (state: RetryProgress | undefined) => void) {
				publish = listener;
				return () => {
					publish = undefined;
				};
			},
			prompt: async () => {
				emit({
					type: "auto_retry_start",
					attempt: 3,
					maxAttempts: 8,
					delayMs: 20000,
					errorMessage: "private-diagnostic",
				});
				publish?.({ ...waiting, phase: "running", deadline: undefined, source: undefined });
				publish?.(undefined);
				emit({ type: "auto_retry_end", success: true, attempt: 3 });
				emit(yieldEnd(undefined));
				return true;
			},
		};
		mockCreateAgentSession(session as unknown as AgentSession);
		const settings = Settings.isolated({});
		settings.setModelRole("default", waiting.model);
		const result = await runSubprocess(
			executorOptions("retry-projection", {
				settings,
				modelOverride: [waiting.model],
				modelRegistry: {
					refresh: async () => {},
					getAvailable: () => [session.model],
					getApiKey: async () => "test-key",
				} as never,
				onProgress: snapshot => {
					snapshots.push(snapshot);
				},
			}),
		);
		expect(snapshots.find(s => s.retryState)?.retryState?.progress?.deadline).toBe(waiting.deadline);
		expect(snapshots.some(s => s.retryState?.progress?.phase === "running")).toBe(true);
		expect(JSON.stringify(snapshots)).not.toContain("private-");
		expect(snapshots.at(-1)?.retryState).toBeUndefined();
		expect(result.retrySummary?.completed).toBe(3);
		expect(result.retryFailure).toBeUndefined();
		expect(publish).toBeUndefined();
	});

	it("follows the serving model's window", async () => {
		const primary = model("sub-omp", "k3-256k", 256_000);
		const fallback = model("openai-codex", "gpt-6-sol", 500_000);
		const snapshots: AgentProgress[] = [];
		const frames: SubagentProgressPayload[] = [];
		const eventBus = new EventBus();
		eventBus.on(TASK_SUBAGENT_PROGRESS_CHANNEL, payload => {
			frames.push(payload as SubagentProgressPayload);
		});
		const { emit, subscribe } = sessionEvents();
		let activeModel = primary;
		const recovery = new TurnRecovery({
			model: () => activeModel,
			thinkingLevel: () => undefined,
			sessionManager: { getSessionId: () => "context-window-swap" },
			settings: Settings.isolated({}),
			modelRegistry: {},
			configWarnings: [],
		} as unknown as TurnRecoveryHost);
		const session = {
			...childSessionDefaults(["yield"]),
			model: primary,
			subscribe,
			get servingModel() {
				return recovery.servingModel;
			},
			get compactionBoundaries() {
				return { thresholdPercent: (128_000 / activeModel.contextWindow!) * 100, speculationPercent: null };
			},
			prompt: async () => {
				activeModel = fallback;
				session.model = fallback;
				await recovery.onAssistantSettledSuccessfully(servedTurn);
				emit({
					type: "retry_fallback_succeeded",
					model: "openai-codex/gpt-6-sol",
					role: "subagent:context-window-swap",
				});
				emit(yieldEnd(undefined));
				return true;
			},
		};
		mockCreateAgentSession(session as unknown as AgentSession);

		const settings = Settings.isolated({});
		settings.setModelRole("default", "sub-omp/k3-256k");
		const result = await runSubprocess(
			executorOptions("context-window-swap", {
				modelOverride: ["sub-omp/k3-256k", "openai-codex/gpt-6-sol"],
				settings,
				modelRegistry: {
					refresh: async () => {},
					getAvailable: () => [primary, fallback],
					getApiKey: async () => "test-key",
				} as never,
				eventBus,
				onProgress: progress => {
					snapshots.push({ ...progress });
				},
			}),
		);

		expect(result.resolvedModelIdentity).toBe("openai-codex/gpt-6-sol");
		expect(result.contextWindow).toBe(500_000);
		// The hub polls streamed progress, not just the settled result.
		expect(
			snapshots.findLast(snapshot => snapshot.resolvedModelIdentity === "openai-codex/gpt-6-sol")?.contextWindow,
		).toBe(500_000);
		// RPC hosts draw these on the gauge, so they must describe the same model as its window.
		for (const { progress, compactionBoundaries } of frames) {
			if (compactionBoundaries)
				expect(compactionBoundaries.thresholdPercent).toBe(12_800_000 / progress.contextWindow!);
		}
		expect(frames.at(-1)?.compactionBoundaries?.thresholdPercent).toBe(25.6);
	});
});
