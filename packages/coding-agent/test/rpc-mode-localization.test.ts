import { expect, it } from "bun:test";
import { MAX_RPC_FRAME_BYTES } from "@oh-my-pi/pi-coding-agent/modes/rpc/rpc-frame";
import { type PendingExtensionRequest, requestRpcFormDialog } from "@oh-my-pi/pi-coding-agent/modes/rpc/rpc-mode";
import { type LanguageScope, withLocale } from "@oh-my-pi/pi-utils/i18n";

it("uses the current RPC host language for late dialog failures without translating submitted field names", async () => {
	const host: LanguageScope = { current: { locale: "en-US" } };
	const pending = new Map<string, PendingExtensionRequest>();
	const frames: object[] = [];
	const html = '<form><input name="name"></form>';
	const result = withLocale(host, () =>
		requestRpcFormDialog(pending, frame => frames.push(frame), MAX_RPC_FRAME_BYTES, html),
	);
	const [id, request] = pending.entries().next().value!;
	expect(frames).toEqual([{ type: "extension_ui_request", id, method: "form", html }]);
	host.current = { locale: "zh-Hans" };
	withLocale(host, () =>
		request.resolve({ type: "extension_ui_response", id, data: { "Session name cannot be empty": "x" } }),
	);
	await expect(result).rejects.toThrow('表单对话框数据包含未知字段 "Session name cannot be empty"');
});
