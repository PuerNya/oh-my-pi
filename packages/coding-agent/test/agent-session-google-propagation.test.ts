import { describe, expect, it } from "bun:test";
import { streamSimple } from "@oh-my-pi/pi-ai/stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { mockSchedulerWaitWithClock } from "./helpers/mock-scheduler-clock";
import { lastAssistant, turn, useRetryFallbackHarness } from "./helpers/retry-fallback-harness";

describe("Google AI Ultra first-use permission propagation", () => {
	const harness = useRetryFallbackHarness();

	it("spends one session retry on the same account after a single-dispatch 403", async () => {
		const model = buildModel({
			id: "gemini-4-hydrogen",
			name: "Hydrogen",
			api: "google-interactions",
			provider: "google-ai-ultra",
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_048_576,
			maxTokens: 65_536,
		});
		harness.authStorage.keys.setRuntime(model.provider, "test-key");
		const accounts: (string | null)[] = [];
		const { session, events, requested } = harness.fallback({
			model,
			settings: { "retry.maxRetries": 1, "retry.modelFallback": false, "retry.maxDelayMs": 5_000 },
			respond: (target, { context }) =>
				streamSimple(target, context, {
					maxHttpAttempts: 1,
					apiKey: ({ error }) => (error ? "sibling" : "first"),
					fetch: async (_input, init) => {
						accounts.push(new Headers(init?.headers).get("authorization"));
						if (accounts.length === 1) {
							const message = "Propagation of the new permission may take a few minutes.";
							return Response.json({ error: { message, code: 403 } }, { status: 403 });
						}
						const frames = [
							{ event_type: "step.start", index: 0, step: { type: "model_output" } },
							{ event_type: "step.delta", index: 0, delta: { type: "text", text: "Ready" } },
							{ event_type: "step.stop", index: 0 },
							{ event_type: "interaction.completed", interaction: { status: "completed", usage: {} } },
						];
						return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""), {
							headers: { "content-type": "text/event-stream" },
						});
					},
				}),
		});
		mockSchedulerWaitWithClock();
		await turn(session);

		expect(events("auto_retry_start").map(event => event.delayMs)).toEqual([2_000]);
		expect(requested).toHaveLength(2);
		expect(accounts).toEqual(["Bearer first", "Bearer first"]);
		expect(lastAssistant(session).stopReason).toBe("stop");
	});
});
