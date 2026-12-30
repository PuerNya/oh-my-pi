import { buildTransformedCodexRequestBody } from "@oh-my-pi/pi-ai/providers/codex-compatible-responses";
import type { Context } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Effort } from "@oh-my-pi/pi-catalog/effort";

const model = buildModel({
	api: "codex-compatible-responses",
	id: "gpt-6.3-astra",
	name: "Astra",
	provider: "openai",
	baseUrl: "https://example.invalid/v1",
	reasoning: true,
	thinking: { mode: "effort", efforts: [Effort.Low] },
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 16384,
});

export async function historyIds(sessionId: string, context: Context) {
	const body = await buildTransformedCodexRequestBody(model, context, {
		sessionId,
		promptCacheKey: "shared",
		providerSessionState: new Map(),
		reasoning: "low",
	});
	if (!body.input) throw new Error("Missing Codex input");
	return body.input.map(item => {
		if (!item.id) throw new Error(`Missing ID for ${item.role}`);
		return item.id;
	});
}

if (import.meta.main) {
	const { sessionId, context }: { sessionId: string; context: Context } = JSON.parse(process.argv[2]);
	console.log(JSON.stringify(await historyIds(sessionId, context)));
}
