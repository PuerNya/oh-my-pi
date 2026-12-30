import type { CodexResponsesApi } from "@oh-my-pi/pi-catalog/types";
import type { Model } from "../types";
import type * as Compatible from "./codex-compatible-responses";
import type * as Native from "./openai-codex-responses";
import type { RequestBody } from "./openai-codex/request-transformer";

type Tail<T extends unknown[]> = T extends [unknown, ...infer Rest] ? Rest : never;

/** Keep the selected transport's module and session state together, including non-streaming entry points. */
interface CodexAdapter<TApi extends CodexResponsesApi> {
	createOpenAICodexCompatibilityMetadata: typeof Compatible.createOpenAICodexCompatibilityMetadata;
	prewarmOpenAICodexResponses(
		model: Model<TApi>,
		options?: Parameters<typeof Compatible.prewarmOpenAICodexResponses>[1],
	): Promise<void>;
	buildTransformedCodexRequestBody(
		model: Model<TApi>,
		...args: Tail<Parameters<typeof Native.buildTransformedCodexRequestBody>>
	): Promise<RequestBody>;
	getOpenAICodexLivePrefix(
		model: Model<TApi>,
		...args: Tail<Parameters<typeof Native.getOpenAICodexLivePrefix>>
	): Pick<Native.CodexLivePrefix, "root" | "responsesLite"> | undefined;
	openCodexCompactionEventStream(
		model: Model<TApi>,
		body: Native.OpenAICodexCompactionBody,
		options: Native.OpenAICodexCompactionStreamOptions,
	): Promise<AsyncGenerator<Record<string, unknown>>>;
}

/** Load only the selected adapter, leaving both transports out of startup and compaction policy inspection. */
export function codexAdapter<TApi extends CodexResponsesApi>(api: TApi): CodexAdapter<TApi>;
export function codexAdapter(api: CodexResponsesApi): CodexAdapter<CodexResponsesApi> {
	if (api === "codex-compatible-responses") {
		const adapter: typeof Compatible = require("./codex-compatible-responses");
		return adapter;
	}
	const adapter: typeof Native = require("./openai-codex-responses");
	return adapter;
}
