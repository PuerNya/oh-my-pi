import { expect, it } from "bun:test";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { pageRpcMessages, RpcMessagesPageError } from "../src/modes/rpc/rpc-messages";

it("localizes stale cursor diagnostics without changing recovery codes or translating transcript content", () => {
	const messages: AgentMessage[] = [
		{ role: "user", content: "first", timestamp: 1 },
		{ role: "user", content: "RPC message cursor is stale", timestamp: 2 },
	];
	const snapshot = { sessionId: "session", leafId: "original", messageCount: 2 };
	const cursor = pageRpcMessages(messages, snapshot, { limit: 1 }).nextCursor;
	const changed = { ...snapshot, leafId: "changed" };
	const stale = () => {
		try {
			pageRpcMessages(messages, changed, { cursor });
		} catch (error) {
			if (!(error instanceof RpcMessagesPageError)) throw error;
			return { code: error.code, message: error.message };
		}
		throw new Error("Expected a stale cursor");
	};
	withLocale("zh-Hans", () => {
		expect(pageRpcMessages(messages, snapshot, { cursor }).messages).toEqual([messages[1]]);
		expect(stale()).toEqual({ code: "stale_cursor", message: "RPC 消息游标已失效" });
	});
	const pack = new Map([["rpc.paging.stale", "Cursor expired"]]);
	expect(withLocale({ current: { locale: "en-US", messages: pack } }, stale)).toEqual({
		code: "stale_cursor",
		message: "Cursor expired",
	});
	expect(withLocale("en-US", stale)).toEqual({ code: "stale_cursor", message: "RPC message cursor is stale" });
});
