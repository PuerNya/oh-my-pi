import { expect, it } from "bun:test";
import * as path from "node:path";
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { RpcClient } from "@oh-my-pi/pi-coding-agent/modes/rpc/rpc-client";
import { legacyThinkingFrame } from "@oh-my-pi/pi-coding-agent/modes/rpc/rpc-compat";
import { isRecord, readJsonl, TempDir } from "@oh-my-pi/pi-utils";

/** A client over the scripted RPC agent; `defaultOn` names the modes its settings turn on. */
function clientFor(directory: string, defaultOn: string[] = []): RpcClient {
	return new RpcClient({
		command: [
			process.execPath,
			path.join(import.meta.dir, "..", "fixtures", "fork-rpc-agent.ts"),
			directory,
			defaultOn.join(","),
		],
		cwd: directory,
		env: { PI_CODING_AGENT_DIR: directory, PI_NO_TITLE: "1" },
	});
}

it("negotiates Ultra automatically and distinguishes discovery from the session selector", async () => {
	using dir = TempDir.createSync("omp-rpc-ultra-");
	const client = clientFor(dir.path(), ["ultra"]);
	try {
		await client.start();
		await client.setThinkingLevel(ThinkingLevel.Ultra);
		expect(await client.getAvailableThinkingLevels()).toEqual([
			ThinkingLevel.Low,
			ThinkingLevel.High,
			ThinkingLevel.Ultra,
		]);
		expect(await client.getState()).toMatchObject({
			thinkingLevel: "ultra",
			thinkingLevels: ["auto", "low", "high", "ultra"],
		});
		expect((await client.getAvailableModels())[0]?.thinking?.efforts).toContain(ThinkingLevel.Ultra);
	} finally {
		await client.stop();
	}
}, 30_000);

it("keeps Ultra out of legacy enums until explicitly negotiated, without changing the session", async () => {
	using dir = TempDir.createSync("omp-rpc-legacy-");
	const child = Bun.spawn(
		[process.execPath, path.join(import.meta.dir, "..", "fixtures", "fork-rpc-agent.ts"), dir.path(), "ultra"],
		{
			cwd: dir.path(),
			env: { ...Bun.env, PI_CODING_AGENT_DIR: dir.path(), PI_NO_TITLE: "1" },
			stdin: "pipe",
			stdout: "pipe",
			stderr: "inherit",
		},
	);
	const frames = readJsonl<unknown>(child.stdout)[Symbol.asyncIterator]();
	const command = async (type: string, params: object = {}) => {
		child.stdin.write(`${JSON.stringify({ type, id: type, ...params })}\n`);
		await child.stdin.flush();
		for (;;) {
			const { value, done } = await frames.next();
			if (done) throw new Error(`RPC ended during ${type}`);
			if (!isRecord(value) || value.type !== "response") continue;
			expect(value).toMatchObject({ command: type, success: true });
			return value.data;
		}
	};
	try {
		await command("set_thinking_level", { level: "ultra" });
		expect(await command("get_state")).toMatchObject({ thinkingLevel: "high", configuredThinkingLevel: "high" });
		expect(await command("negotiate_protocol", { protocolVersion: 2 })).toEqual({ protocolVersion: 2 });
		const thinking = { efforts: ["low", "high"] };
		expect(await command("get_available_models")).toMatchObject({ models: [{ thinking }] });
		expect(await command("get_state")).toMatchObject({
			model: { thinking },
			thinkingLevels: ["auto", "low", "high"],
			thinkingLevel: "high",
		});
		expect(await command("get_available_thinking_levels")).toEqual({ levels: ["low", "high"] });
		expect(await command("negotiate_protocol", { protocolVersion: 2, supportsUltra: true })).toEqual({
			protocolVersion: 2,
			supportsUltra: true,
		});
		expect(await command("get_state")).toMatchObject({ thinkingLevel: "ultra", configuredThinkingLevel: "ultra" });
	} finally {
		child.kill();
		await child.exited;
	}
}, 30_000);

it("projects only typed events and picker selectors, not opaque user data", () => {
	const event = { type: "thinking_level_changed", thinkingLevel: "ultra", configured: "ultra", resolved: "ultra" };
	const projected = { ...event, thinkingLevel: "medium", configured: "medium", resolved: "medium" };
	expect(legacyThinkingFrame(event)).toEqual(projected);
	expect(legacyThinkingFrame({ type: "subagent_event", payload: { event } })).toEqual({
		type: "subagent_event",
		payload: { event: projected },
	});
	const frame = {
		type: "response",
		success: true,
		command: "get_model_picker",
		data: { rows: [{ name: "ultra", thinking: ["auto", "high", "ultra"], thinkingLevel: "ultra" }] },
	};
	expect(legacyThinkingFrame(frame)).toMatchObject({
		data: { rows: [{ name: "ultra", thinking: ["auto", "high"], thinkingLevel: "high" }] },
	});
	const history = { type: "response", success: true, command: "get_entries", data: { entries: [event, frame] } };
	expect(legacyThinkingFrame(history)).toBe(history);
	expect(event.thinkingLevel).toBe("ultra");
});
it("get_state reports modes that settings turn on by default, and follows the slash commands that turn them off", async () => {
	using dir = TempDir.createSync("omp-rpc-mode-state-");
	const client = clientFor(dir.path(), ["extended-context", "computer", "stt"]);
	try {
		await client.start();
		expect(await client.getState()).toMatchObject({
			extendedContextEnabled: true,
			computerActive: true,
			dictationAvailable: true,
		});

		for (const command of ["/extended-context off", "/computer off"]) {
			await client.promptAndWait(command);
		}
		expect(await client.getState()).toMatchObject({ extendedContextEnabled: false, computerActive: false });
	} finally {
		await client.stop();
	}
}, 30_000);

it("get_state reports dictation as unavailable offline when no dictation model matches the session provider", async () => {
	using dir = TempDir.createSync("omp-rpc-mode-state-stt-offline-");
	const client = clientFor(dir.path(), ["stt", "offline"]);
	try {
		await client.start();
		expect(await client.getState()).toMatchObject({ dictationAvailable: false });
	} finally {
		await client.stop();
	}
}, 30_000);

it("get_state reports dictation as available offline when a dictation model matches the session provider", async () => {
	using dir = TempDir.createSync("omp-rpc-mode-state-stt-offline-match-");
	const client = clientFor(dir.path(), ["stt", "offline", "stt-session-model"]);
	try {
		await client.start();
		expect(await client.getState()).toMatchObject({ dictationAvailable: true });
	} finally {
		await client.stop();
	}
}, 30_000);

it("get_state reports where the session compacts, and nothing once automatic compaction is turned off", async () => {
	using dir = TempDir.createSync("omp-rpc-mode-state-compaction-");
	const client = clientFor(dir.path(), ["compaction"]);
	try {
		await client.start();
		expect((await client.getState()).codexBudget).toBeNull();
		expect((await client.getState()).compactionBoundaries).toEqual({
			thresholdPercent: 50,
			speculationPercent: 43.75,
		});

		await client.setAutoCompaction(false);
		expect((await client.getState()).compactionBoundaries).toBeNull();
	} finally {
		await client.stop();
	}
}, 30_000);

it("reports the gateway item limit after a turn without treating it as a token threshold", async () => {
	using dir = TempDir.createSync("omp-rpc-mode-state-gateway-");
	const client = clientFor(dir.path(), ["gateway-budget", "compaction"]);
	try {
		await client.start();
		expect((await client.getState()).codexBudget).toEqual({ inputItems: 1, maxMessages: 2, nextAction: "none" });
		await client.promptAndWait("Continue");
		const state = await client.getState();
		expect(state.codexBudget).toEqual({ inputItems: 3, maxMessages: 2, nextAction: "compact" });
		expect((await client.getContextBreakdown()).codexBudget).toEqual(state.codexBudget ?? undefined);
		await client.setAutoCompaction(false);
		expect((await client.getState()).codexBudget).toMatchObject({ inputItems: 3, nextAction: "none" });
	} finally {
		await client.stop();
	}
}, 30_000);

it("get_state follows a model preset switch", async () => {
	using dir = TempDir.createSync("omp-rpc-mode-state-preset-");
	const client = clientFor(dir.path(), ["model-preset"]);
	try {
		await client.start();
		expect((await client.getState()).modelPresets).toEqual({ names: ["alpha"], active: null });

		await client.promptAndWait("/modelpreset switch alpha");
		expect((await client.getState()).modelPresets).toEqual({ names: ["alpha"], active: "alpha" });
	} finally {
		await client.stop();
	}
}, 30_000);

it("get_state reports every mode off when settings leave them off", async () => {
	using dir = TempDir.createSync("omp-rpc-mode-state-off-");
	const client = clientFor(dir.path());
	try {
		await client.start();
		expect(await client.getState()).toMatchObject({
			extendedContextEnabled: false,
			computerActive: false,
			dictationAvailable: false,
		});
	} finally {
		await client.stop();
	}
}, 30_000);
