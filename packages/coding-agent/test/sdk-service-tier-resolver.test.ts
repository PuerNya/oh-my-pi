import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import * as path from "node:path";
import { Effort, type Model } from "@oh-my-pi/pi-ai";
import { NO_AUTH_SENTINEL } from "@oh-my-pi/pi-ai/auth-retry";
import { resolveAgentServiceTierOverride } from "@oh-my-pi/pi-coding-agent/config/service-tier";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
	type CreateAgentSessionOptions,
	createAgentSession,
	type ExtensionFactory,
} from "@oh-my-pi/pi-coding-agent/sdk";
import type { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { CODEX_EFFORT_CUSTOM_TYPE } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import { parseSessionEntries } from "@oh-my-pi/pi-coding-agent/session/session-loader";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { codexSpawnParent } from "@oh-my-pi/pi-coding-agent/task/root-session";
import { TempDir, withTimeout } from "@oh-my-pi/pi-utils";
import { createInMemoryAuthStorage } from "./helpers/agent-session-setup";
import { bareSessionOptions } from "./helpers/sdk-bare-session";

function providerExtension(
	provider: string,
	api: string,
	baseUrl: string,
	modelIdent: string,
	reasoning = false,
): ExtensionFactory {
	return pi => {
		pi.registerProvider(provider, {
			baseUrl,
			apiKey: "RUNTIME_KEY",
			api,
			models: [
				{
					id: modelIdent,
					name: modelIdent,
					reasoning,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 128000,
					maxTokens: 8192,
				},
			],
		});
	};
}

const runtimeProviderExtension = providerExtension(
	"runtime-provider",
	"openai-completions",
	"https://runtime.example.com/v1",
	"runtime-model",
);
const deferredCodexProviderExtension = providerExtension(
	"openai-codex",
	"openai-codex-responses",
	"https://chatgpt.com/backend-api",
	"deferred-model",
);

const originalNoTitle = Bun.env.PI_NO_TITLE;
const originalWebSocket = globalThis.WebSocket;

class CapturingWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;
	static instances: CapturingWebSocket[] = [];
	static created?: PromiseWithResolvers<CapturingWebSocket>;

	readonly headers: Record<string, string>;
	readonly frames: Array<Record<string, unknown>> = [];
	readyState = CapturingWebSocket.CONNECTING;
	binaryType = "arraybuffer";
	onopen: ((event: Event) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	onclose: ((event: CloseEvent) => void) | null = null;
	onmessage: ((event: MessageEvent) => void) | null = null;

	constructor(
		readonly url: string,
		options?: { headers?: Record<string, string>; proxy?: string },
	) {
		this.headers = options?.headers ?? {};
		CapturingWebSocket.instances.push(this);
		CapturingWebSocket.created?.resolve(this);
		queueMicrotask(() => {
			if (this.readyState !== CapturingWebSocket.CONNECTING) return;
			this.readyState = CapturingWebSocket.OPEN;
			this.onopen?.(new Event("open"));
		});
	}

	send(data: unknown): void {
		if (typeof data !== "string") throw new Error("Expected a JSON WebSocket frame");
		const frame = JSON.parse(data) as Record<string, unknown>;
		this.frames.push(frame);
		if (frame.type !== "response.create") return;
		const responseId = `resp_sdk_${this.frames.filter(candidate => candidate.type === "response.create").length}`;
		if (frame.generate === false) {
			const data = JSON.stringify({
				type: "response.completed",
				response: { id: responseId, status: "completed", output: [] },
			});
			queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
		} else queueMicrotask(() => emitTextResponse(responseId, data => this.onmessage?.({ data } as MessageEvent)));
	}

	close(code = 1000, reason = "closed"): void {
		if (this.readyState === CapturingWebSocket.CLOSED) return;
		this.readyState = CapturingWebSocket.CLOSED;
		this.onclose?.({ code, reason } as CloseEvent);
	}
}

function emitTextResponse(id: string, send: (data: string) => void): void {
	const message = { type: "message", id: `msg_${id}`, role: "assistant" };
	const text = "offline response";
	const usage = { input_tokens: 5, output_tokens: 3, total_tokens: 8, input_tokens_details: { cached_tokens: 0 } };
	for (const payload of [
		{ type: "response.created", response: { id } },
		{ type: "response.output_item.added", item: { ...message, status: "in_progress", content: [] } },
		{ type: "response.content_part.added", part: { type: "output_text", text: "" } },
		{ type: "response.output_text.delta", delta: text },
		{
			type: "response.output_item.done",
			item: { ...message, status: "completed", content: [{ type: "output_text", text }] },
		},
		{ type: "response.completed", response: { id, status: "completed", usage } },
	]) {
		send(JSON.stringify(payload));
	}
}

// Cold SDK requests inspect upgrade headers through `ws`, not the global WebSocket used by prewarm.
function serveGateway(
	frames: Record<string, unknown>[],
	upgrades?: Headers[],
	onPrewarm?: () => void,
	holdTurn?: () => boolean,
) {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request, server) {
			upgrades?.push(request.headers);
			if (!server.upgrade(request)) return new Response(null, { status: 400 });
		},
		websocket: {
			message(socket, data) {
				const frame = JSON.parse(String(data));
				frames.push(frame);
				const id = `resp_sdk_${frames.length}`;
				if (frame.generate === false) {
					socket.send(
						JSON.stringify({ type: "response.completed", response: { id, status: "completed", output: [] } }),
					);
					onPrewarm?.();
				} else if (!holdTurn?.()) emitTextResponse(id, event => socket.send(event));
			},
		},
	});
}

function installCapturingWebSocket(): void {
	CapturingWebSocket.instances = [];
	CapturingWebSocket.created = Promise.withResolvers<CapturingWebSocket>();
	globalThis.WebSocket = CapturingWebSocket as unknown as typeof WebSocket;
}

async function waitForPrewarmSocket(): Promise<CapturingWebSocket> {
	return (
		CapturingWebSocket.instances[0] ??
		(await withTimeout(CapturingWebSocket.created!.promise, 10_000, "Codex prewarm WebSocket did not open in 10s"))
	);
}

function gatewayMetadata(frame: Record<string, unknown>): Record<string, unknown> {
	const metadata = frame.client_metadata as Record<string, string>;
	return JSON.parse(metadata["x-codex-turn-metadata"]);
}

describe.serial("createAgentSession resolveServiceTierByFamily", () => {
	const authStorages: AuthStorage[] = [];
	let tempDir: TempDir;

	beforeEach(() => {
		Bun.env.PI_NO_TITLE = "1";
		tempDir = TempDir.createSync("omp-service-tier-");
		vi.spyOn(globalThis, "fetch").mockImplementation(
			Object.assign(
				async () => {
					throw new Error("Unexpected network request in SDK service-tier regression test");
				},
				{ preconnect: globalThis.fetch.preconnect },
			),
		);
	});

	afterEach(() => {
		globalThis.WebSocket = originalWebSocket;
		vi.restoreAllMocks();
		for (const authStorage of authStorages.splice(0)) authStorage.close();
		tempDir.removeSync();
		if (originalNoTitle === undefined) delete Bun.env.PI_NO_TITLE;
		else Bun.env.PI_NO_TITLE = originalNoTitle;
	});

	function sessionOptions(
		settings: Settings,
		extra: Partial<CreateAgentSessionOptions> = {},
		authStorage = createInMemoryAuthStorage(),
	): CreateAgentSessionOptions {
		if (!authStorages.includes(authStorage)) authStorages.push(authStorage);
		return {
			...bareSessionOptions(),
			cwd: tempDir.path(),
			agentDir: tempDir.path(),
			authStorage,
			modelRegistry: new ModelRegistry(authStorage, path.join(tempDir.path(), "models.yml")),
			settings,
			sessionManager: SessionManager.inMemory(),
			rules: [],
			preloadedCustomToolPaths: [],
			toolNames: ["read"],
			...extra,
		};
	}

	const allTiers = (tier: string) => ({ "tier.openai": tier, "tier.anthropic": tier, "tier.google": tier });

	it.each([
		{
			name: "an exact-agent override over configured tiers",
			tiers: { "tier.openai": "default", "tier.anthropic": "priority", "tier.google": "flex" },
			override: "priority",
			expected: "priority",
		},
		{ name: "an omitted resolver", tiers: allTiers("none"), override: undefined, expected: undefined },
		{ name: "an explicit default override", tiers: allTiers("none"), override: "default", expected: "default" },
	] as const)(
		"routes Codex prewarm and the first turn from the final model with $name",
		async ({ tiers, override, expected }) => {
			installCapturingWebSocket();
			const { session } = await createAgentSession(
				sessionOptions(
					Settings.isolated({
						"providers.openaiWebsockets": "on",
						enabledModels: ["openai-codex/deferred-model"],
						...tiers,
					}),
					{
						extensions: [deferredCodexProviderExtension],
						modelPattern: "openai-codex/deferred-model",
						...(override
							? { resolveServiceTierByFamily: model => resolveAgentServiceTierOverride(override, model, {}) }
							: {}),
					},
				),
			);
			try {
				const socket = await waitForPrewarmSocket();
				expect(session.model?.id).toBe("deferred-model");
				expect(session.serviceTierByFamily).toEqual(expected ? { openai: expected } : {});
				expect(socket.headers["x-codex-routing-hint"]).toBe(
					expected ? `model=deferred-model;tier=${expected}` : "model=deferred-model",
				);
				await session.prompt("first turn");
				const firstFrame = socket.frames.find(frame => frame.type === "response.create");
				expect(firstFrame?.model).toBe("deferred-model");
				expect(firstFrame?.service_tier).toBe(expected);
				expect(CapturingWebSocket.instances).toHaveLength(1);
			} finally {
				await session.dispose();
			}
		},
	);

	it("reuses the gateway prewarm for the first turn without opening an official Codex session", async () => {
		installCapturingWebSocket();
		const api = "codex-compatible-responses";
		const modelPattern = "gateway/chat";
		const { session } = await createAgentSession(
			sessionOptions(Settings.isolated({ "providers.openaiWebsockets": "on", enabledModels: [modelPattern] }), {
				extensions: [providerExtension("gateway", api, "https://gateway.example.com/v1", "chat")],
				modelPattern,
			}),
		);
		try {
			const socket = await waitForPrewarmSocket();
			expect(socket.url).toBe("wss://gateway.example.com/v1/responses");
			expect(socket.headers.originator).toBe("codex_cli_rs");
			await session.prompt("first turn");
			const [prewarm, turn] = socket.frames;
			expect(prewarm).toMatchObject({ model: "chat", type: "response.create", generate: false });
			expect(prewarm.input).toEqual([expect.objectContaining({ role: "developer" })]);
			expect(prewarm.tools).toContainEqual(expect.objectContaining({ name: "read" }));
			expect(turn).toMatchObject({ model: "chat", previous_response_id: "resp_sdk_1", tools: prewarm.tools });
			expect(turn).not.toHaveProperty("generate");
			expect(prewarm).not.toHaveProperty("text");
			expect(turn).not.toHaveProperty("text");
			expect(JSON.stringify(turn.input)).toContain("first turn");
			expect(CapturingWebSocket.instances).toHaveLength(1);
			expect(session.providerSessionState.has(api)).toBe(true);
			expect(session.providerSessionState.has("openai-codex-responses")).toBe(false);
		} finally {
			await session.dispose();
		}
	});

	function gatewaySession(extra: Partial<CreateAgentSessionOptions>, baseUrl = "https://gateway.example.com/v1") {
		const modelPattern = "gateway/chat";
		return createAgentSession(
			sessionOptions(Settings.isolated({ "providers.openaiWebsockets": "on", enabledModels: [modelPattern] }), {
				extensions: [providerExtension("gateway", "codex-compatible-responses", baseUrl, "chat")],
				modelPattern,
				...extra,
			}),
		);
	}

	it("keeps a task's spawning turn across prewarm and dispatch, independent of cache affinity", async () => {
		installCapturingWebSocket();
		const { session: parent } = await gatewaySession({ providerSessionId: "provider-parent" });
		try {
			const first = await waitForPrewarmSocket();
			await parent.prompt("delegate");
			const turn = gatewayMetadata(first.frames.at(-1)!);
			expect(turn.turn_id).toBeTruthy();
			installCapturingWebSocket();
			const { session: child } = await gatewaySession({
				agentId: "Research",
				parentTaskPrefix: "Research",
				parentAgentId: "Main",
				taskDepth: 1,
				codexParent: codexSpawnParent(parent),
				providerPromptCacheKey: "shared-cache",
			});
			try {
				const socket = await waitForPrewarmSocket();
				await child.prompt("investigate");
				const lineage = {
					thread_id: child.sessionId,
					parent_thread_id: "provider-parent",
					agent_name: "/root/research",
					subagent_kind: "thread_spawn",
					history_initialization: "new",
				};
				const parentHeaders = {
					"x-openai-subagent": "collab_spawn",
					"x-codex-parent-thread-id": "provider-parent",
				};
				expect(socket.headers).toMatchObject(parentHeaders);
				expect(socket.frames.at(-1)!.client_metadata).toMatchObject(parentHeaders);
				expect(gatewayMetadata(socket.frames[0])).toMatchObject({ ...lineage, request_kind: "prewarm" });
				expect(gatewayMetadata(socket.frames.at(-1)!)).toMatchObject({
					...lineage,
					request_kind: "turn",
					parent_turn_id: turn.turn_id,
					root_turn_id: turn.turn_id,
					thread_source: "subagent",
				});
			} finally {
				await child.dispose();
			}
		} finally {
			await parent.dispose();
		}
	});

	it.each(["openai-codex", "gateway"])(
		"reuses one opaque OAuth handshake for %s without a withheld tier",
		async provider => {
			const frames: Record<string, unknown>[] = [];
			const upgrades: Headers[] = [];
			const ready = Promise.withResolvers<void>();
			using server = serveGateway(frames, upgrades, ready.resolve);
			const modelPattern = `${provider}/gpt-6.3-astra`;
			const tiers: (string | undefined)[] = [];
			const { session } = await createAgentSession(
				sessionOptions(
					Settings.isolated({
						"providers.openaiWebsockets": "on",
						enabledModels: [modelPattern],
						"tier.openai": "priority",
					}),
					{
						extensions: [
							providerExtension(
								provider,
								"codex-compatible-responses",
								`${server.url}v1`,
								"gpt-6.3-astra",
								true,
							),
						],
						modelPattern: `${modelPattern}:low`,
						getApiKey: () => context => {
							tiers.push(context.serviceTier);
							return {
								apiKey: "opaque",
								oauthIdentity: { accountId: "selected" },
								serviceTierUnavailable: true,
							};
						},
					},
				),
			);
			try {
				await withTimeout(ready.promise, 10_000, "Missing OAuth prewarm frame");
				await session.prompt("first turn");
				expect(upgrades).toHaveLength(1);
				const internal = provider === "openai-codex";
				expect(upgrades[0].get("chatgpt-account-id")).toBe(internal ? "selected" : null);
				expect(upgrades[0].get("x-codex-routing-hint")).toBe(internal ? "model=gpt-6.3-astra" : null);
				expect(upgrades[0].has("x-codex-installation-id")).toBe(false);
				expect(tiers[0]).toBe("priority");
				expect(frames).toHaveLength(2);
				expect(frames[0].generate).toBe(false);
				expect(frames[1]).not.toHaveProperty("generate");
				for (const frame of frames) expect(frame).not.toHaveProperty("service_tier");
				const user = session.messages.findLast(message => message.role === "user");
				const turnId = gatewayMetadata(frames[1]).turn_id;
				if (typeof turnId !== "string" || !user) throw new Error("Missing SDK turn");
				expect(user.codexTurnId).toBe(turnId);
				const input = frames[1].input as Record<string, unknown>[];
				const sent = input.find(item => item.id === user?.codexMessageId);
				expect(sent?.role).toBe("user");
				if (internal) {
					expect(sent?.internal_chat_message_metadata_passthrough).toMatchObject({
						turn_id: turnId,
						create_time: user.timestamp / 1000,
						content_item_metadata: [
							{ provenance: { type: "harness", hook: false } },
							{ provenance: { type: "user" } },
						],
					});
				} else expect(sent).not.toHaveProperty("internal_chat_message_metadata_passthrough");
			} finally {
				await session.dispose();
			}
		},
	);

	it("keeps the installation ID nested on anonymous trusted WebSocket prewarm", async () => {
		installCapturingWebSocket();
		const { session } = await gatewaySession({ getApiKey: () => NO_AUTH_SENTINEL }, "https://api.openai.com/v1");
		try {
			const socket = await waitForPrewarmSocket();
			await session.prompt("first turn");
			expect(socket.headers).not.toHaveProperty("authorization");
			expect(socket.headers).not.toHaveProperty("x-codex-installation-id");
			expect(socket.frames[0].client_metadata).toMatchObject({ "x-codex-installation-id": expect.any(String) });
		} finally {
			await session.dispose();
		}
	});

	it("keeps the same native JTD-derived format on the prewarm and the first WebSocket turn", async () => {
		const frames: Record<string, unknown>[] = [];
		const warm = Promise.withResolvers<void>();
		using server = serveGateway(frames, undefined, warm.resolve);
		const { session } = await createAgentSession(
			sessionOptions(
				Settings.isolated({ "providers.openaiWebsockets": "on", enabledModels: ["gateway/gpt-6.3-astra"] }),
				{
					extensions: [
						providerExtension("gateway", "codex-compatible-responses", `${server.url}v1`, "gpt-6.3-astra", true),
					],
					modelPattern: "6.3-astra:low",
					outputSchema: { properties: { answer: { type: "string" } } },
					outputSchemaMode: "strict",
				},
			),
		);
		try {
			await withTimeout(warm.promise, 10_000, "Missing format prewarm");
			await session.prompt("answer");
			expect(frames[0].generate).toBe(false);
			expect(frames[0].text).toMatchObject({
				verbosity: "low",
				format: {
					type: "json_schema",
					name: "codex_output_schema",
					strict: true,
					schema: { type: "object", required: ["answer"] },
				},
			});
			expect(frames[1].text).toEqual(frames[0].text);
			expect(frames[1].previous_response_id).toBe("resp_sdk_1");
		} finally {
			await session.dispose();
		}
	});

	it("resolves 6.3-astra:low to the gateway's Lite model on a real WebSocket", async () => {
		const frames: Record<string, unknown>[] = [];
		using server = serveGateway(frames);
		const { session } = await createAgentSession(
			sessionOptions(
				Settings.isolated({
					"providers.openaiWebsockets": "on",
					enabledModels: ["gateway/gpt-6.3-astra"],
				}),
				{
					extensions: [
						providerExtension("gateway", "codex-compatible-responses", `${server.url}v1`, "gpt-6.3-astra", true),
					],
					modelPattern: "6.3-astra:low",
				},
			),
		);
		try {
			expect(session.model?.provider).toBe("gateway");
			await session.prompt("test low");
			const turn = frames.at(-1)!;
			expect(turn).toMatchObject({
				model: "gpt-6.3-astra",
				tool_choice: "auto",
				parallel_tool_calls: false,
				store: false,
				text: { verbosity: "low" },
				client_metadata: { ws_request_header_x_openai_internal_codex_responses_lite: "true" },
			});
			expect(turn.reasoning).toEqual({ effort: "low", context: "all_turns" });
			expect(turn).not.toHaveProperty("generate");
			expect(turn).not.toHaveProperty("tools");
			expect(turn).not.toHaveProperty("stream_options");
			expect(gatewayMetadata(turn)).not.toHaveProperty("sampling_request_id");
			expect(frames[0].input).toContainEqual(
				expect.objectContaining({
					type: "additional_tools",
					tools: expect.arrayContaining([expect.objectContaining({ name: "read" })]),
				}),
			);
		} finally {
			await session.dispose();
		}
	});

	it("distinguishes a new thread with supplied history from a cleared context", async () => {
		const frames: Record<string, unknown>[] = [];
		using server = serveGateway(frames);
		const { session } = await gatewaySession({}, `${server.url}v1`);
		try {
			await session.prompt("original");
			const initial = gatewayMetadata(frames.at(-1)!);
			const fresh = session.freshSession()!;
			await session.prompt("continue");
			const supplied = gatewayMetadata(frames.at(-1)!);
			expect(supplied).toMatchObject({
				thread_id: fresh.sessionId,
				history_initialization: "supplied_history",
				window_id: `${fresh.sessionId}:0`,
			});
			expect(supplied.context_window_id).not.toBe(initial.context_window_id);
			await session.resetSessionContext();
			await session.prompt("start over");
			const cleared = gatewayMetadata(frames.at(-1)!);
			expect(cleared).toMatchObject({ thread_id: session.sessionId, history_initialization: "cleared" });
			expect(cleared.thread_id).not.toBe(fresh.sessionId);
			expect(cleared.window_id).toBe(`${session.sessionId}:0`);
			expect(cleared.context_window_id).not.toBe(supplied.context_window_id);
		} finally {
			await session.dispose();
		}
	});

	it("distinguishes live forks, switched transcripts and startup clones on the wire", async () => {
		const frames: Record<string, unknown>[] = [];
		using server = serveGateway(frames);
		const manager = SessionManager.create(tempDir.path(), tempDir.join("original"));
		const { session } = await gatewaySession({ sessionManager: manager }, `${server.url}v1`);
		const original = session.sessionId;
		const file = manager.getSessionFile()!;
		let initial: Record<string, unknown>;
		try {
			await session.prompt("original");
			initial = gatewayMetadata(frames.at(-1)!);
			const userIds = () =>
				(frames.at(-1)!.input as { id: string; role?: string }[])
					.filter(item => item.role === "user")
					.map(item => item.id);
			const originalId = userIds().at(-1)!;
			expect(originalId).toMatch(/^msg_[\da-f]{8}-[\da-f]{4}-7/);
			expect(await session.fork()).toBe(true);
			await session.prompt("on the fork");
			expect(userIds()).toContain(originalId);
			expect(userIds().at(-1)).not.toBe(originalId);
			const fork = gatewayMetadata(frames.at(-1)!);
			expect(fork).toMatchObject({
				thread_id: session.sessionId,
				forked_from_thread_id: original,
				history_initialization: "warm_fork",
			});
			expect(fork).not.toHaveProperty("parent_thread_id");
			expect(await session.switchSession(file)).toBe(true);
			await session.prompt("resumed");
			expect(userIds()).toContain(originalId);
			const resumed = gatewayMetadata(frames.at(-1)!);
			expect(resumed).toMatchObject({
				thread_id: original,
				history_initialization: "cold_resume",
				context_window_id: initial.context_window_id,
				window_id: `${original}:0`,
			});
			expect(resumed).not.toHaveProperty("forked_from_thread_id");
		} finally {
			await session.dispose();
		}
		for (const clone of [false, true]) {
			installCapturingWebSocket();
			const sessionManager = clone
				? await SessionManager.forkFrom(file, tempDir.path(), tempDir.join("clone"))
				: await SessionManager.open(file, tempDir.path());
			const { session: restored } = await gatewaySession({ sessionManager });
			try {
				const socket = await waitForPrewarmSocket();
				const metadata = JSON.parse(socket.headers["x-codex-turn-metadata"]);
				expect(metadata).toMatchObject({
					thread_id: restored.sessionId,
					history_initialization: clone ? "cold_fork" : "cold_resume",
				});
				if (clone) expect(metadata.forked_from_thread_id).toBe(original);
				else expect(metadata.context_window_id).toBe(initial.context_window_id);
				expect(JSON.stringify(metadata)).not.toContain(tempDir.path());
			} finally {
				await restored.dispose();
			}
		}
	});

	it("saves an effort change before the first output and resumes the same turn without duplicating updates", async () => {
		const frames: Record<string, unknown>[] = [];
		const warm = Promise.withResolvers<void>();
		let received = Promise.withResolvers<void>();
		let hold = true;
		using server = serveGateway(frames, undefined, warm.resolve, () => {
			received.resolve();
			return hold;
		});
		const start = (sessionManager: SessionManager, cold = false) =>
			createAgentSession(
				sessionOptions(
					Settings.isolated({ "providers.openaiWebsockets": "on", enabledModels: ["openai-codex/gpt-6.3-astra"] }),
					{
						sessionManager,
						modelPattern: "6.3-astra:low",
						extensions: [
							providerExtension(
								"openai-codex",
								"codex-compatible-responses",
								`${server.url}v1`,
								"gpt-6.3-astra",
								true,
							),
							pi => {
								if (cold) pi.on("before_provider_request", event => event.payload);
							},
						],
					},
				),
			);
		const manager = SessionManager.create(tempDir.path(), tempDir.join("interrupted"));
		const file = manager.getSessionFile()!;
		const updates = () =>
			(frames.at(-1)!.input as Record<string, unknown>[])
				.filter(item => item.type === "configuration_update")
				.map(item => item.reasoning);
		const saved = async () =>
			parseSessionEntries(await Bun.file(file).text()).filter(
				entry => entry.type === "custom" && entry.customType === CODEX_EFFORT_CUSTOM_TYPE,
			);
		const { session } = await start(manager);
		let turnId: unknown;
		try {
			await withTimeout(warm.promise, 10_000, "Missing low prewarm");
			expect(frames[0].reasoning).toMatchObject({ effort: "low" });
			session.setThinkingLevel(Effort.High);
			const pending = session.prompt("interrupted request");
			await withTimeout(received.promise, 10_000, "Missing first turn");
			turnId = gatewayMetadata(frames.at(-1)!).turn_id;
			expect(updates()).toEqual([{ effort: "high" }]);
			const recorded = await saved();
			expect(recorded).toMatchObject([{ data: { turnId, update: "high" } }]);
			await session.abort();
			await pending;
		} finally {
			await session.dispose();
		}
		for (const level of [Effort.High, Effort.Low]) {
			received = Promise.withResolvers<void>();
			hold = level === Effort.High;
			const { session: restored } = await start(await SessionManager.open(file, tempDir.path()), true);
			try {
				restored.setThinkingLevel(level);
				await restored.resume();
				await withTimeout(received.promise, 10_000, "Missing resumed turn");
				const frame = frames.at(-1)!;
				expect(gatewayMetadata(frame)).toMatchObject({ turn_id: turnId, reasoning_effort: level });
				expect(frame.reasoning).toMatchObject({ effort: level });
				expect(updates()).toEqual([{ effort: level }]);
				expect((frame.input as unknown[]).at(-1)).toEqual({
					type: "configuration_update",
					reasoning: { effort: level },
				});
				expect(await saved()).toHaveLength(hold ? 1 : 2);
				if (hold) await restored.abort();
				await restored.waitForIdle();
			} finally {
				await restored.dispose();
			}
		}
		const { session: next } = await start(await SessionManager.open(file, tempDir.path()), true);
		try {
			await next.prompt("new user turn");
			expect(gatewayMetadata(frames.at(-1)!).turn_id).not.toBe(turnId);
			expect(updates()).toEqual([{ effort: "low" }, { effort: "low" }]);
		} finally {
			await next.dispose();
		}
	}, 30_000);

	it("counts legacy checkpoints only on the active branch since clear", async () => {
		const frames: Record<string, unknown>[] = [];
		using server = serveGateway(frames);
		const manager = SessionManager.inMemory();
		const addCheckpoint = (content: string) => {
			const kept = manager.appendMessage({ role: "user", content, timestamp: Date.now() });
			return manager.appendCompaction("summary", undefined, kept, 100);
		};
		addCheckpoint("before reset");
		manager.appendResetBoundary();
		const checkpoint = addCheckpoint("active");
		addCheckpoint("abandoned");
		manager.branch(checkpoint);
		const { session } = await gatewaySession({ sessionManager: manager }, `${server.url}v1`);
		try {
			await session.prompt("continue");
			const received = gatewayMetadata(frames.at(-1)!);
			expect(received).toMatchObject({ window_number: 1, window_id: `${session.sessionId}:1` });
			await session.resetSessionContext();
			await session.prompt("start over");
			const cleared = gatewayMetadata(frames.at(-1)!);
			expect(cleared).toMatchObject({ window_number: 0, window_id: `${session.sessionId}:0` });
			expect(cleared.context_window_id).not.toBe(received.context_window_id);
		} finally {
			await session.dispose();
		}
	});

	it("restores a committed Codex window on resume and ordinary forks, but not in a spawned clone", async () => {
		const frames: Record<string, unknown>[] = [];
		using server = serveGateway(frames);
		const manager = SessionManager.create(tempDir.path(), tempDir.join("windows"));
		const file = manager.getSessionFile()!;
		const start = (sessionManager: SessionManager) =>
			createAgentSession(
				sessionOptions(
					Settings.isolated({
						"providers.openaiWebsockets": "on",
						enabledModels: ["gateway/gpt-6.3-astra"],
						"compaction.keepRecentTokens": 1,
						"compaction.autoContinue": false,
					}),
					{
						sessionManager,
						modelPattern: "6.3-astra:low",
						extensions: [
							providerExtension(
								"gateway",
								"codex-compatible-responses",
								`${server.url}v1`,
								"gpt-6.3-astra",
								true,
							),
							pi => {
								pi.on("session_before_compact", ({ preparation }) => ({
									compaction: {
										summary: "First turn completed.",
										firstKeptEntryId: preparation.firstKeptEntryId,
										tokensBefore: preparation.tokensBefore,
										details: {},
									},
								}));
							},
						],
					},
				),
			);
		const { session } = await start(manager);
		let committed: Record<string, unknown>;
		try {
			await session.prompt("first turn");
			await session.prompt("second turn");
			const initial = gatewayMetadata(frames.at(-1)!);
			await session.compact();
			await session.prompt("after compaction");
			committed = gatewayMetadata(frames.at(-1)!);
			expect(committed).toMatchObject({ window_id: `${session.sessionId}:1`, window_number: 1 });
			expect(committed.context_window_id).not.toBe(initial.context_window_id);
			expect(await session.fork()).toBe(true);
			await session.prompt("on the live fork");
			expect(gatewayMetadata(frames.at(-1)!)).toMatchObject({
				window_id: `${session.sessionId}:1`,
				context_window_id: committed.context_window_id,
				forked_from_thread_id: committed.thread_id,
				history_initialization: "warm_fork",
			});
		} finally {
			await session.dispose();
		}
		for (const kind of ["resume", "fork", "tan"] as const) {
			const restored =
				kind === "resume"
					? await SessionManager.open(file, tempDir.path())
					: await SessionManager.forkFrom(file, tempDir.path(), tempDir.join(kind), undefined, {
							trigger: kind,
							resetInheritedCost: kind === "tan",
						});
			const { session: next } = await start(restored);
			try {
				await next.prompt(`continue ${kind}`);
				const received = gatewayMetadata(frames.at(-1)!);
				const number = kind === "tan" ? 0 : 1;
				expect(received).toMatchObject({ window_number: number, window_id: `${next.sessionId}:${number}` });
				if (kind === "tan") expect(received.context_window_id).not.toBe(committed.context_window_id);
				else expect(received.context_window_id).toBe(committed.context_window_id);
			} finally {
				await next.dispose();
			}
		}
	}, 30_000);

	it("evaluates the resolver against the model resolved from a deferred pattern and replaces the configured tiers", async () => {
		const resolvedModels: Array<Model | undefined> = [];
		const { session } = await createAgentSession(
			sessionOptions(Settings.isolated({ "tier.anthropic": "priority" }), {
				extensions: [runtimeProviderExtension],
				// Only the extension can resolve this pattern, so dispatch-time resolution would see no model.
				modelPattern: "runtime-provider/runtime-model",
				resolveServiceTierByFamily: model => {
					resolvedModels.push(model);
					return { openai: "scale" };
				},
			}),
		);
		try {
			expect(resolvedModels.map(model => model && `${model.provider}/${model.id}`)).toEqual([
				"runtime-provider/runtime-model",
			]);
			expect(session.serviceTierByFamily).toEqual({ openai: "scale" });
		} finally {
			await session.dispose();
		}
	});

	it("persists an empty resolved tier map so a reopened session does not re-derive tiers from settings", async () => {
		const authStorage = createInMemoryAuthStorage();
		const sessionFile = path.join(tempDir.path(), "session.jsonl");
		// A cold revival rebuilds from `priority` settings; the spawn's per-agent override resolved to no tier.
		const settings = Settings.isolated({ "tier.openai": "priority" });
		for (const resolveServiceTierByFamily of [() => ({}), undefined]) {
			const sessionManager = await SessionManager.open(sessionFile, tempDir.path());
			const { session } = await createAgentSession(
				sessionOptions(settings, { sessionManager, resolveServiceTierByFamily }, authStorage),
			);
			try {
				expect(session.serviceTierByFamily).toEqual({});
			} finally {
				await session.dispose();
			}
		}
	});
});
