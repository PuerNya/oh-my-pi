import { describe, expect, it, vi } from "bun:test";
import { NO_AUTH_SENTINEL } from "@oh-my-pi/pi-ai/auth-retry";
import { streamCodexCompatibleResponses } from "@oh-my-pi/pi-ai/providers/codex-compatible-responses";
import type { AssistantMessage, FetchImpl } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { applyCodexGatewayHeaders } from "../src/providers/codex-compatible-headers";
import { withEnv } from "./helpers";
import {
	CHATGPT_BACKEND,
	createCodexTestContext,
	createCodexTestToken,
	createCompletedCodexSse,
	installCodexTestHooks,
} from "./helpers/tai5";

installCodexTestHooks();

const loopback = "http://127.0.0.1:2455/backend-api";
const small = { model: "gpt-6.3-astra", stream: true, input: [] };
const large = { ...small, instructions: "test ".repeat(300) };

async function send({
	provider = "openai-codex",
	baseUrl = loopback,
	apiKey = createCodexTestToken(),
	accountId,
	compression,
	payload = small,
	status = 200,
	headers,
}: {
	provider?: string;
	baseUrl?: string;
	apiKey?: string;
	accountId?: string;
	compression?: string;
	payload?: typeof small;
	status?: number;
	headers?: Record<string, string>;
} = {}) {
	const model = buildModel({
		api: "codex-compatible-responses",
		id: small.model,
		name: "Astra",
		provider,
		baseUrl,
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
		preferWebsockets: false,
	});
	const requests: { headers: Headers; encoding: string | null; body: RequestInit["body"] }[] = [];
	const fetch: FetchImpl = async (_input, init) => {
		const headers = new Headers(init?.headers);
		requests.push({ headers, encoding: headers.get("content-encoding"), body: init?.body });
		if (requests.length === 1 && status !== 200) return new Response("unsupported encoding", { status });
		return new Response(createCompletedCodexSse("Hello"), { headers: { "content-type": "text/event-stream" } });
	};
	let result!: AssistantMessage;
	await withEnv({ PI_REQUEST_COMPRESSION: compression }, async () => {
		result = await streamCodexCompatibleResponses(model, createCodexTestContext(), {
			apiKey,
			oauthIdentity: accountId ? { accountId } : undefined,
			fetch,
			headers,
			reasoning: "low",
			onPayload: async () => payload,
		}).result();
	});
	return { model, requests, result };
}

describe("Codex-compatible Responses HTTP compression", () => {
	it.each([
		{ baseUrl: CHATGPT_BACKEND, apiKey: NO_AUTH_SENTINEL, attached: false },
		{ baseUrl: CHATGPT_BACKEND, apiKey: "opaque", attached: true },
		{ baseUrl: loopback, apiKey: "opaque", attached: false },
	])("gates the installation header on authenticated trusted HTTP and compact requests: %j", async options => {
		const installation = "x-codex-installation-id";
		const headers = { Authorization: "stale", [installation]: "fixture" };
		const { requests, model } = await send({ ...options, headers });
		applyCodexGatewayHeaders(headers, model, `${options.baseUrl}/responses/compact`, options.apiKey);
		for (const wire of [requests[0].headers, new Headers(headers)]) {
			expect(wire.has("authorization")).toBe(options.apiKey !== NO_AUTH_SENTINEL);
			expect(wire.has(installation)).toBe(options.attached);
		}
	});
	it("compresses even small OAuth requests at a loopback base URL by default", async () => {
		const { requests, result } = await send();
		expect(result.stopReason).toBe("stop");
		expect(requests).toHaveLength(1);
		const [{ body, encoding }] = requests;
		expect(encoding).toBe("zstd");
		if (!(body instanceof Uint8Array)) throw new Error("expected binary request");
		expect(JSON.parse(new TextDecoder().decode(Bun.zstdDecompressSync(body)))).toEqual(small);
	});

	it("uses the selected OAuth account for opaque access tokens", async () => {
		const { requests } = await send({ apiKey: "opaque", accountId: "fixture", compression: "1" });
		expect(requests.map(request => request.encoding)).toEqual(["zstd"]);
	});

	it.each([{ provider: "workbench", accountId: "fixture" }, { apiKey: "api-key" }, { compression: "0" }])(
		"keeps plain JSON on an official host for %j",
		async options => {
			const { requests } = await send({ ...options, baseUrl: CHATGPT_BACKEND, payload: large });
			expect(requests).toHaveLength(1);
			expect(requests[0].encoding).toBeNull();
			expect(JSON.parse(String(requests[0].body))).toEqual(large);
		},
	);

	it("does not retry plain JSON or disable compression after a rejection", async () => {
		const { requests, result } = await send({ status: 415 });
		expect(result.stopReason).toBe("error");
		expect(requests.map(request => request.encoding)).toEqual(["zstd"]);
		expect((await send()).requests.map(request => request.encoding)).toEqual(["zstd"]);
	});

	it("reuses the prepared bytes across transient HTTP retries", async () => {
		const { requests, result } = await send({ status: 500 });
		expect(result.stopReason).toBe("stop");
		expect(requests.map(request => request.encoding)).toEqual(["zstd", "zstd"]);
		expect(requests[1].body).toBe(requests[0].body);
	});

	it("rejects conflicting content encoding before sending", async () => {
		const { requests, result } = await send({ headers: { "Content-Encoding": "gzip" } });
		expect(requests).toEqual([]);
		expect(result.errorMessage).toContain("content-encoding is already set");
	});

	it("surfaces local compression failure without a plain resend", async () => {
		vi.spyOn(Bun, "zstdCompress").mockRejectedValue(new Error("zstd unavailable"));
		const { requests, result } = await send();
		expect(requests).toEqual([]);
		expect(result.errorMessage).toContain("zstd unavailable");
	});
});
