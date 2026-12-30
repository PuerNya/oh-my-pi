import { describe, expect, test } from "bun:test";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import {
	type BranchSummaryEntry,
	type CustomMessageEntry,
	DEFAULT_COMPACTION_SETTINGS,
	findCutPoint,
	isTurnStartEntry,
	prepareCompaction,
	type SessionMessageEntry,
} from "@oh-my-pi/pi-agent-core/compaction";
import { Tokenizer } from "@oh-my-pi/pi-agent-core/tokenizer";
import { createAssistantMessage, createUserMessage } from "./helpers";

const tokenizer = new Tokenizer();

let seq = 0;
function base(type: string) {
	const id = `e${seq++}`;
	return { id, parentId: null, timestamp: new Date().toISOString(), type };
}

const message = (content: SessionMessageEntry["message"]): SessionMessageEntry => ({
	...base("message"),
	type: "message",
	message: content,
});
const assistantEntry = (text: string) => message(createAssistantMessage([{ type: "text", text }]));

const customMessageEntry = (content: string): CustomMessageEntry => ({
	...base("custom_message"),
	type: "custom_message",
	customType: "test",
	content,
	display: true,
});
const branchSummaryEntry = (summary: string): BranchSummaryEntry => ({
	...base("branch_summary"),
	type: "branch_summary",
	fromId: "branch-root",
	summary,
});

function userEntry(text: string): SessionMessageEntry {
	return { ...base("message"), type: "message", message: createUserMessage(text) };
}

function executionEntry(role: "bashExecution" | "pythonExecution", excludeFromContext = false): SessionMessageEntry {
	return {
		...base("message"),
		type: "message",
		message: {
			role,
			...(role === "bashExecution" ? { command: "cat build.log" } : { code: "print(open('build.log').read())" }),
			output: "build step finished without warnings",
			exitCode: 0,
			cancelled: false,
			truncated: false,
			timestamp: 0,
			...(excludeFromContext ? { excludeFromContext: true } : {}),
		} as unknown as SessionMessageEntry["message"],
	};
}

describe("Codex input item cuts", () => {
	const model = { ...getBundledModel("openai", "gpt-5"), api: "codex-compatible-responses" as const, maxMessages: 6 };
	const settings = { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 20_000 };
	const call = (...ids: string[]) =>
		message(
			createAssistantMessage(
				ids.map(id => ({ type: "toolCall", name: "read", id, arguments: {} })),
				"toolUse",
			),
		);
	const result = (toolCallId: string) =>
		message({
			role: "toolResult",
			toolCallId,
			toolName: "read",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: 1,
		});

	test.each([3, 6])("chooses the closest complete tail under target %i without retaining everything", target => {
		const middle = userEntry("middle");
		const latest = userEntry("latest");
		const entries = [
			userEntry("first"),
			assistantEntry("a"),
			middle,
			assistantEntry("b"),
			latest,
			assistantEntry("c"),
		];
		const prepared = prepareCompaction(entries, settings, model, tokenizer, { target, maximum: 6 });
		expect(prepared?.firstKeptEntryId).toBe(target === 3 ? latest.id : middle.id);
	});

	test("keeps the complete current request at the retention ceiling even below the token budget", () => {
		const request = userEntry("current");
		const entries = [userEntry("old"), assistantEntry("done"), request, call("a", "b"), result("a"), result("b")];
		expect(prepareCompaction(entries, settings, model, tokenizer)).toBeUndefined();
		const prepared = prepareCompaction(entries, settings, model, tokenizer, { target: 2, maximum: 5 });
		expect(prepared?.firstKeptEntryId).toBe(request.id);
		expect(prepared?.isSplitTurn).toBe(false);
	});

	test("splits oversized tool turns before a whole parallel batch, counting each call and result", () => {
		const request = userEntry("current");
		const batch = call("a", "b");
		const entries = [request, call("old"), result("old"), batch, result("a"), result("b")];
		const prepared = prepareCompaction(entries, settings, model, tokenizer, { target: 3, maximum: 5 });
		expect(prepared?.firstKeptEntryId).toBe(batch.id);
		expect(prepared?.turnPrefixMessages[0]).toEqual(request.message);
		expect(prepared?.recentMessages.map(m => m.role)).toEqual(["assistant", "toolResult", "toolResult"]);
	});

	test("only a fully completed final batch may leave no raw tail", () => {
		const request = userEntry("continue this exact task");
		const batch = call("a", "b");
		const entries = [request, batch, result("a")];
		const budget = { target: 1, maximum: 2 };
		const pending = prepareCompaction(entries, settings, model, tokenizer, budget);
		expect(pending?.firstKeptEntryId).toBe(batch.id);
		const completed = prepareCompaction([...entries, result("b")], settings, model, tokenizer, budget);
		expect(completed?.firstKeptEntryId).toBe("");
		expect(completed?.turnPrefixMessages.map(m => m.role)).toEqual(["user", "assistant", "toolResult", "toolResult"]);
	});

	test.each([{ codexSplitTurn: true }, { kind: "codex-rotation", splitTurn: true }])(
		"continues an empty-tail split only after the next batch completes (%j)",
		details => {
			const previous = {
				...base("compaction"),
				type: "compaction" as const,
				firstKeptEntryId: "",
				summary: "first batch",
				tokensBefore: 100,
				details,
			};
			const entries = [userEntry("current"), call("a"), result("a"), previous, call("b", "c"), result("b")];
			const budget = { target: 1, maximum: 2 };
			expect(prepareCompaction(entries, settings, model, tokenizer, budget)).toBeUndefined();
			const next = prepareCompaction([...entries, result("c")], settings, model, tokenizer, budget);
			expect(next?.firstKeptEntryId).toBe("");
			expect(next?.turnPrefixMessages.map(m => m.role)).toEqual(["assistant", "toolResult", "toolResult"]);
		},
	);

	test("never summarizes a pending parallel call to retain a later notice", () => {
		const batch = call("a", "b");
		const entries = [
			userEntry("current"),
			call("old"),
			result("old"),
			batch,
			result("a"),
			customMessageEntry("notice"),
		];
		const prepared = prepareCompaction(entries, settings, model, tokenizer, { target: 1, maximum: 4 });
		expect(prepared?.firstKeptEntryId).toBe(batch.id);
	});
});

describe("findCutPoint backward scan boundaries", () => {
	test.each([
		["custom_message", () => customMessageEntry("x".repeat(100_000))],
		["branch_summary", () => branchSummaryEntry("s".repeat(100_000))],
	])("does not re-admit an oversized %s during backward scan", (_type, oversized) => {
		const assistant = assistantEntry("small answer");
		const entries = [oversized(), assistant];

		const cut = findCutPoint(entries, tokenizer, 0, entries.length, 20_000);
		expect(cut).toMatchObject({ firstKeptEntryIndex: 1, isSplitTurn: true, turnStartIndex: 0 });

		const preparation = prepareCompaction(entries, { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 20_000 });
		expect(preparation?.firstKeptEntryId).toBe(assistant.id);
		expect(preparation?.recentMessages).toEqual([assistant.message]);
	});

	test("retains fitting custom_message without marking a split turn", () => {
		const oldAssistant = assistantEntry("x".repeat(100_000));
		const custom = customMessageEntry("small question");
		const assistant = assistantEntry("small answer");
		const entries = [oldAssistant, custom, assistant];

		const cut = findCutPoint(entries, tokenizer, 0, entries.length, 20_000);
		expect(cut).toMatchObject({ firstKeptEntryIndex: 1, isSplitTurn: false, turnStartIndex: -1 });

		const preparation = prepareCompaction(entries, { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 20_000 });
		expect(preparation?.firstKeptEntryId).toBe(custom.id);
		expect(preparation?.messagesToSummarize).toEqual([oldAssistant.message]);
		expect(preparation?.turnPrefixMessages).toEqual([]);
		expect(preparation?.recentMessages).toHaveLength(2);
	});

	test("ignores excluded bash executions for both cut points and turn boundaries", () => {
		const user = userEntry("Review the build");
		const assistant = assistantEntry("x".repeat(100_000));
		const excluded = executionEntry("bashExecution", true);
		const entries = [user, assistant, excluded];

		expect(isTurnStartEntry(excluded)).toBe(false);
		const cut = findCutPoint(entries, tokenizer, 0, entries.length, 20_000);
		expect(cut).toEqual({ firstKeptEntryIndex: 1, turnStartIndex: 0, isSplitTurn: true });

		const preparation = prepareCompaction(entries, { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 20_000 });
		expect(preparation?.firstKeptEntryId).toBe(assistant.id);
		expect(preparation?.messagesToSummarize).toEqual([]);
		expect(preparation?.turnPrefixMessages).toEqual([user.message]);
		expect(preparation?.recentMessages).toEqual([assistant.message]);
	});

	test("treats a Python execution as the start of a retainable turn", () => {
		const user = userEntry("Review the old build");
		const oldAssistant = assistantEntry("x".repeat(100_000));
		const python = executionEntry("pythonExecution");
		const assistant = assistantEntry("small answer");
		const entries = [user, oldAssistant, python, assistant];

		const cut = findCutPoint(entries, tokenizer, 0, entries.length, 20_000);
		expect(cut).toEqual({ firstKeptEntryIndex: 2, turnStartIndex: -1, isSplitTurn: false });

		const preparation = prepareCompaction(entries, { ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: 20_000 });
		expect(preparation?.firstKeptEntryId).toBe(python.id);
		expect(preparation?.messagesToSummarize).toEqual([user.message, oldAssistant.message]);
		expect(preparation?.turnPrefixMessages).toEqual([]);
		expect(preparation?.recentMessages).toEqual([python.message, assistant.message]);
	});

	describe("counts the reasoning the latest turn replays when its tool calls were abandoned", () => {
		// The replay keeps the latest assistant turn byte-for-byte, so a turn
		// whose tool calls ended on max_tokens still sends its 30,000 tokens of
		// signed reasoning, and the kept tail must count them.
		const opus = getBundledModel("anthropic", "claude-opus-5-5");
		const fromOpus = (content: AssistantMessage["content"], stop: AssistantMessage["stopReason"]) => ({
			...createAssistantMessage(content, stop),
			api: opus.api,
			provider: opus.provider,
			model: opus.id,
		});
		const abandoned = (): SessionMessageEntry => {
			const latest = fromOpus(
				[
					{ type: "thinking", thinking: "Plan the read.", thinkingSignature: "s".repeat(4000) },
					{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } },
				],
				"length",
			);
			latest.usage = { ...latest.usage, output: 30_000, totalTokens: 30_000 };
			return message(latest);
		};
		const history = () => [
			message(createUserMessage("x".repeat(40_000))),
			assistantEntry("first answer"),
			message(createUserMessage("next question")),
		];

		test("as the newest entry", () => {
			const entries = [...history(), abandoned()];
			const cut = findCutPoint(entries, new Tokenizer(opus), 0, entries.length, 20_000);
			expect(cut.firstKeptEntryIndex).toBe(3);
		});

		test("behind a newer turn the replay drops for its malformed tool call", () => {
			// The replay drops the malformed call and with it the whole turn, so
			// the abandoned turn before it is the request's latest.
			const malformed = fromOpus([{ type: "toolCall", id: "call-2", name: "", arguments: {} }], "toolUse");
			const entries = [...history(), abandoned(), message(malformed)];
			const cut = findCutPoint(entries, new Tokenizer(opus), 0, entries.length, 20_000);
			expect(cut.firstKeptEntryIndex).toBe(4);
		});
	});
});
