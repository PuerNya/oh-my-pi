import { expect, it } from "bun:test";
import { formatShakeSummary } from "@oh-my-pi/pi-coding-agent/session/compaction";
import {
	lookupBuiltinSlashCommand,
	type SlashCommandRuntime,
} from "@oh-my-pi/pi-coding-agent/slash-commands/builtin-registry";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";

it("renders nested effort defaults at invocation time without translating model selectors", async () => {
	const effort = lookupBuiltinSlashCommand("effort")!.handle!;
	const output: string[] = [];
	const runtime = {
		session: {
			model: { reasoning: true },
			configuredThinkingLevel: () => undefined,
			getAvailableEffortSelectors: () => ["low", "high"],
		},
		output: (text: string) => output.push(text),
	} as unknown as SlashCommandRuntime;
	const run = () => effort({ name: "effort", args: "", text: "/effort" }, runtime);
	await withLocale("zh-Hans", run);
	const messages = new Map([
		["slash.mode.thinkingStatus", "{levels} / {level}"],
		["slash.mode.thinkingDefault", "auto"],
	]);
	await withLocale({ current: { locale: "en-US", messages } }, run);
	await withLocale("en-US", run);
	expect(output).toEqual([
		"思考强度：模型默认值\n可用选项：low, high",
		"low, high / auto",
		"Thinking: model default\nAvailable: low, high",
	]);
});

it("localizes mixed shake counts for display but keeps the persisted summary in English", () => {
	const result = {
		mode: "thinking" as const,
		toolResultsDropped: 0,
		blocksDropped: 0,
		thinkingBlocksDropped: 1,
		interruptedThinkingNotesDropped: 2,
		thinkingBlocksKept: 1,
		tokensFreed: 75,
	};
	withLocale("zh-Hans", () => {
		expect(formatShakeSummary(result, "已精简上下文")).toBe(
			"已精简上下文：已从模型上下文中移除 1 个思考块和 2 条思考中断记录（约释放 75 个词元）；保留了 1 个思考块，因为删除它不会改变模型收到的内容。",
		);
		expect(formatShakeSummary(result)).toBe(
			"Dropped 1 thinking block and 2 interrupted-thinking notes from the model context (~75 tokens freed); 1 thinking block was kept because removing it would not change what the model receives.",
		);
	});
});
