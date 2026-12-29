import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, UserMessage } from "@oh-my-pi/pi-ai";
import type { WriteContext } from "../internal-urls/types";
import type { ToolSession } from "../tools/registry";
import type { IrcMessage } from "./irc-types";
import { MAIN_AGENT_ID } from "../registry/agent-hub-types";
import { isRecord } from "@oh-my-pi/pi-utils";
import { escapeHarnessTags } from "../session/harness-tags";

/** Only local registry names have a Codex path. Mesh addresses are not children of this root. */
export function codexAgentPath(id: string): string | undefined {
	if (id === MAIN_AGENT_ID) return "/root";
	if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(id)) return undefined;
	const segments = id.toLowerCase().replaceAll("-", "_").split(".");
	if (segments.includes("root")) return undefined;
	return `/root/${segments.join("/")}`;
}

export function acceptedMailSource(message: AssistantMessage | undefined): IrcMessage["codexSource"] {
	if (
		message?.api !== "codex-compatible-responses" ||
		message.stopReason === "aborted" ||
		message.stopReason === "error" ||
		(message.providerPayload?.type === "openaiResponsesHistory" && message.providerPayload.codexInterrupted) ||
		!message.responseId ||
		!message.provider
	) {
		return undefined;
	}
	return { responseId: message.responseId, provider: message.provider };
}

/** Only the active batch of the sender's own loop can attribute a write to a response. */
export function toolMailSource(
	session: Pick<ToolSession, "agentRegistry" | "getAgentSession" | "isDisposed">,
	senderId: string,
	call: WriteContext["toolCall"],
): IrcMessage["codexSource"] {
	if (!call?.context?.primarySessionToolCall) return undefined;
	const batch = call.context.toolCall;
	const active = batch?.toolCalls[batch.index];
	if (!active || active.id !== call.id) return undefined;
	const sender = session.getAgentSession?.();
	if (!sender || session.agentRegistry?.get(senderId)?.session !== sender || session.isDisposed?.()) return undefined;
	const messages = sender.messages;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message.role === "toolResult") {
			if (message.toolCallId === call.id) return undefined;
			continue;
		}
		if (message.role !== "assistant") return undefined;
		const matches = message.content.some(
			block => block.type === "toolCall" && block.id === call.id && block.name === active.name,
		);
		return matches ? acceptedMailSource(message) : undefined;
	}
	return undefined;
}

// Only live deliveries carry provenance. Custom payloads and replayed transcript fields cannot mint it.
export const ircMail = new WeakMap<AgentMessage, NonNullable<UserMessage["codexMail"]>>();

export function bindIrcMail(record: AgentMessage, message: IrcMessage, threadId: string, startsTurn: boolean): void {
	const delivery: NonNullable<UserMessage["codexMail"]> = { id: message.id, threadId };
	const author = codexAgentPath(message.from);
	const recipient = codexAgentPath(message.to);
	if (author && recipient && author !== recipient) {
		delivery.native = { id: `amsg_${Bun.randomUUIDv7()}`, author, recipient };
	}
	if (startsTurn) delivery.startsTurn = true;
	const source = message.codexSource;
	ircMail.set(record, source ? { ...delivery, provider: source.provider, responseId: source.responseId } : delivery);
	// After a restart only the delivery is known. Never serialize the sender's sampling ID.
	if (record.role === "user") record.codexMail = delivery;
	else if (record.role === "custom" && record.details && typeof record.details === "object") {
		Object.assign(record.details, { codexDelivery: delivery });
	}
}

/** Restored mail keeps its identity but never claims a live sender's response ID. */
export function projectCodexMail(record: AgentMessage, user: UserMessage, compatible: boolean): void {
	const details =
		record.role === "custom" && record.customType === "irc:incoming" && isRecord(record.details)
			? record.details
			: undefined;
	const parent = record.role === "user" ? record.parentIrc : undefined;
	let mail = ircMail.get(record);
	if (!mail) {
		const saved = parent && record.role === "user" ? record.codexMail : details?.codexDelivery;
		if (!isRecord(saved) || typeof saved.id !== "string" || typeof saved.threadId !== "string") {
			if (user.codexMail) delete user.codexMail;
			return;
		}
		mail = { id: saved.id, threadId: saved.threadId };
		if (saved.startsTurn === true) mail.startsTurn = true;
		const native = saved.native;
		const from = parent?.from ?? details?.from;
		if (
			isRecord(native) &&
			typeof from === "string" &&
			typeof native.author === "string" &&
			native.author === codexAgentPath(from) &&
			typeof native.recipient === "string" &&
			/^\/root(?:\/[a-z0-9_]+)*$/.test(native.recipient) &&
			typeof native.id === "string" &&
			/^amsg_[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(native.id)
		) {
			mail.native = { id: native.id, author: native.author, recipient: native.recipient };
		}
	}
	user.codexMail = mail;
	const text = parent?.body ?? details?.message;
	if (compatible && mail.native && typeof text === "string") {
		user.content = [{ type: "text", text: escapeHarnessTags(text) }];
	}
}
