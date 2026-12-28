/** OpenAI Responses / Codex provider-native server compaction helpers. */

import {
	type CompactionSettings as EngineCompactionSettings,
	shouldUseProviderNativeCompaction,
} from "@oh-my-pi/pi-agent-core/compaction";
import type { Model } from "@oh-my-pi/pi-ai";
import { isCodexResponsesApi } from "@oh-my-pi/pi-catalog/types";

/** Whether `model` uses OpenAI Responses / Codex server compaction. */
export function isOpenAiRemoteCompactionModel(
	model: Model | null | undefined,
	settings: EngineCompactionSettings,
): boolean {
	if (!model) return false;
	return (
		(model.api === "openai-responses" || isCodexResponsesApi(model.api) || model.api === "azure-openai-responses") &&
		shouldUseProviderNativeCompaction(model, settings)
	);
}
