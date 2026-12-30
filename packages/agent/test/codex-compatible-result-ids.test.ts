import { expect, it } from "bun:test";
import { type } from "@oh-my-pi/omptype";
import { agentLoopContinue } from "@oh-my-pi/pi-agent-core/agent-loop";
import type { AgentTool } from "@oh-my-pi/pi-agent-core/types";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { createAssistantMessage } from "./helpers";
import { toLlm } from "./helpers/uagent2";

it("identifies actual Codex results before persistence, including resumed custom calls", async () => {
	const tool: AgentTool = {
		name: "lookup",
		label: "Lookup",
		description: "Look up a value",
		parameters: type({}),
		execute: async () => ({ content: [{ type: "text", text: "found" }], details: {} }),
	};
	for (const api of ["codex-compatible-responses", "openai-codex-responses"] as const) {
		const mock = createMockModel({ responses: [{ content: ["finished"] }] });
		const tail = createAssistantMessage(
			[
				{ type: "toolCall", id: "a|fc_a", name: tool.name, arguments: {} },
				{ type: "toolCall", id: "b|ctc_b", name: tool.name, customWireName: "lookup", arguments: {} },
			],
			"toolUse",
		);
		tail.api = api;
		const run = agentLoopContinue(
			{ systemPrompt: [], messages: [tail], tools: [tool] },
			{ model: mock.model, convertToLlm: toLlm },
			undefined,
			mock.stream,
		);
		const delivered = [];
		for await (const event of run) {
			if (event.type === "message_end" && event.message.role === "toolResult") {
				delivered.push(event.message.codexResultId);
			}
		}
		if (api === "codex-compatible-responses") {
			expect(delivered[0]).toMatch(/^fco_[\da-f]{8}-[\da-f]{4}-7/);
			expect(delivered[1]).toMatch(/^ctco_[\da-f]{8}-[\da-f]{4}-7/);
		} else {
			expect(delivered).toEqual([undefined, undefined]);
		}
		const saved = (await run.result()).filter(message => message.role === "toolResult");
		expect(saved.map(message => message.codexResultId)).toEqual(delivered);
	}
});
