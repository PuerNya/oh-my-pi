import { describe, expect, it } from "bun:test";
import * as os from "node:os";
import * as path from "node:path";
import {
	emitExtensionLoadNotifications,
	formatExtensionLoadNotifications,
} from "@oh-my-pi/pi-coding-agent/extensibility/extensions/load-errors";
import { loadExtensions } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/loader";
import { noticeEvent, noticeMessage } from "@oh-my-pi/pi-coding-agent/i18n/session-notices";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { TempDir } from "@oh-my-pi/pi-utils";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";

describe("extension load startup notifications", () => {
	it("shows one localized loader heading, without stripping an exception's own words", async () => {
		await using dir = await TempDir.create("omp-extension-load-ui-");
		const faulty = dir.join("faulty.ts");
		const invalid = dir.join("invalid.ts");
		const missing = dir.join("missing.ts");
		await Bun.write(faulty, 'export default function(){throw new Error("Failed to load extension: ENOENT {raw}")}');
		await Bun.write(invalid, "export const value = 42;");
		const { errors } = await loadExtensions([faulty, invalid, missing], dir.path());
		const [binding, factory, loading] = withLocale("zh-Hans", () => formatExtensionLoadNotifications(errors, true));
		expect(binding).toContain("失败：Failed to load extension: ENOENT {raw}");
		expect(factory).toContain("未导出有效的工厂函数");
		expect(loading).toContain("加载扩展");
		expect(loading).not.toContain("Failed to load extension:");
		const events: Extract<AgentSessionEvent, { type: "notice" }>[] = [];
		emitExtensionLoadNotifications(
			{
				emitNotice(level, message, source, presentation) {
					events.push(noticeEvent({ type: "notice", level, message, source }, presentation));
				},
			},
			errors,
		);
		expect(events.map(event => event.message)).toEqual(formatExtensionLoadNotifications(errors));
		expect(events[0].message).toContain("Failed to load extension: Failed to load extension: ENOENT {raw}");
		expect(withLocale("zh-Hans", () => noticeMessage(events[0]))).toBe(binding);
	});
	it("formats load failures as sanitized single-line warnings for TUI and print startup paths", () => {
		const homeDir = os.homedir();
		const extensionPath = path.join(homeDir, "omp-notification-fixture", "plugin\tname", "extension.ts");
		const tailMarker = "TAIL_MARKER_AFTER_TRUNCATION";
		const [message] = formatExtensionLoadNotifications([
			{
				path: extensionPath,
				error: `SyntaxError: Missing named export\n\tat extension loader\n${"x".repeat(200)}${tailMarker}`,
			},
		]);

		expect(message).toBeDefined();
		expect(message?.startsWith("Failed to load extension ~/omp-notification-fixture/plugin")).toBe(true);
		expect(message).toContain("name/extension.ts: SyntaxError: Missing named export at extension loader");
		expect(message).not.toContain(homeDir);
		expect(message).not.toContain("\n");
		expect(message).not.toContain("\t");
		expect(message).not.toContain(tailMarker);
	});
});
