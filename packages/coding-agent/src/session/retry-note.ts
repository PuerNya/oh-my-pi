import type { AssistantRetryRecoveryKind } from "@oh-my-pi/pi-ai";
import { sessionText } from "../i18n/session-feedback";

export function retryNote(recovery: AssistantRetryRecoveryKind, limited: boolean, text = sessionText): string {
	const parts: string[] = [];
	if (limited) parts.push(text("sessionUI.retry.rateLimited"));
	else if (recovery === "plain") parts.push(text("sessionUI.retry.problem"));
	if (recovery === "credential") parts.push(text("sessionUI.retry.account"));
	else if (recovery === "model") parts.push(text("sessionUI.retry.model"));
	else if (recovery === "wait") parts.push(text("sessionUI.retry.wait"));
	parts.push(text("sessionUI.retry.retried"));
	return parts.join(text("sessionUI.retry.join"));
}
