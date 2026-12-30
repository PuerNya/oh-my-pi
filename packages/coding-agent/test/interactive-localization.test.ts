import { expect, it, vi } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { executeBuiltinSlashCommand } from "../src/slash-commands/builtin-registry";
import {
	emitLocalizedNotice,
	emitSessionNotice,
	fromThreadNotice,
	noticeEvent,
	toThreadNotice,
} from "../src/i18n/session-notices";
import { RpcSessionEventForwarder } from "../src/modes/rpc/rpc-session-events";
import { LeanSessionKit } from "./helpers/sdk-lean-session";
import { EventController } from "../src/modes/controllers/event-controller";
import type { AgentSessionEvent } from "../src/session/agent-session-events";
import { customDescription, extensionDescription, fileDescription } from "../src/slash-commands/menu-description";
import { createInteractiveModeContext } from "./helpers/interactive-mode-context";

it.each([
	["/reload", "unchanged", false, "上下文已是最新"],
	["/reload keep", "unchanged", true, "变更暂缓应用"],
	["/reload keep", "carried", true, "其他变更暂缓应用"],
	["/reload", "carried", false, "原缓存仍可用"],
	["/reload keep", "folded", false, "下次请求时生效"],
	["/reload", "folded", false, "一次缓存未命中"],
] as const)("reports %s with head %s and held=%s in the local UI", async (command, head, held, expected) => {
	const ctx = createInteractiveModeContext({
		session: { headChangeHeld: held, reloadAll: async () => ({ head, errors: [] }) },
	});
	await withLocale("zh-Hans", () => executeBuiltinSlashCommand(command, { ctx }));
	expect(ctx.showStatus).toHaveBeenCalledWith(expect.stringContaining(expected));
});

it("distinguishes an empty reload tree from partial failure and preserves plugin and agent names", async () => {
	const ctx = createInteractiveModeContext({
		session: {
			reloadAll: async () => ({ head: "unchanged", errors: [] }),
			reloadSubagents: async () => ({ reloaded: 0, changed: 0, failed: [] }),
		},
	});
	await withLocale("zh-Hans", async () => {
		await executeBuiltinSlashCommand("/reload tree", { ctx });
		expect(ctx.showStatus).toHaveBeenCalledWith(expect.stringContaining("没有需要重新加载的活动子智能体"));
		ctx.session.reloadAll = async () => ({ head: "folded", errors: [{ path: "plugin-{raw}.ts", error: "EIO" }] });
		ctx.session.reloadSubagents = async () => ({ reloaded: 2, changed: 1, failed: ["alpha-beta"] });
		await executeBuiltinSlashCommand("/reload tree", { ctx });
		expect(ctx.showWarning).toHaveBeenCalledWith(
			expect.stringMatching(/2 个子智能体.*1 个有变更.*alpha-beta\n?.*\n.*继续使用已有版本.*plugin-\{raw\}.ts/),
		);
	});
});

it("shows queued reloads immediately and retains the subsequent error detail", async () => {
	const pending = Promise.withResolvers<never>();
	const failed = Promise.withResolvers<string>();
	const ctx = createInteractiveModeContext({
		session: { reloadWouldWait: true, reloadAll: () => pending.promise },
		showStatus: message => {
			if (message.includes("EACCES")) failed.resolve(message);
		},
	});
	await withLocale("zh-Hans", async () => {
		const status = vi.spyOn(ctx, "showStatus");
		try {
			await executeBuiltinSlashCommand("/reload", { ctx });
			expect(status).toHaveBeenCalledWith(expect.stringContaining("加入队列"));
			pending.reject(new Error("EACCES"));
			expect(await failed.promise).toBe("重新加载失败：EACCES");
		} finally {
			status.mockRestore();
		}
	});
});

it("uses the session language for direct SDK operations outside the creating host", async () => {
	await using kit = new LeanSessionKit("omp-sdk-languages-");
	const zh = await kit.start({ language: "zh-CN", agentId: "direct-zh", bindProcessState: false });
	const en = await kit.start({ language: "en-US", agentId: "direct-en", bindProcessState: false });
	await Promise.all([
		withLocale("en-US", async () => {
			await expect(zh.fork("entry-{raw}")).rejects.toThrow("用于派生会话的条目 ID 无效：entry-{raw}");
			await expect(zh.resume()).rejects.toThrow("没有可恢复的内容");
			await expect(zh.setModel(zh.model!)).rejects.toThrow("没有适用于 openai/gpt-4o-mini 的 API 密钥");
			expect(() => zh.setForcedToolChoice("external-{name}")).toThrow("工具“external-{name}”当前未启用");
		}),
		withLocale("zh-Hans", async () => {
			await expect(en.fork("entry-{raw}")).rejects.toThrow("Invalid entry ID for forking: entry-{raw}");
			await expect(en.resume()).rejects.toThrow("Nothing to resume");
			await expect(en.setModelTemporary(en.model!)).rejects.toThrow("No API key for openai/gpt-4o-mini");
		}),
	]);
});

it("localizes grouped auto-learn actions per SDK host and renders their source without changing the RPC field", async () => {
	await using kit = new LeanSessionKit("omp-locale-notice-");
	const zh = await kit.start({ language: "zh-CN", agentId: "zh-host", bindProcessState: false });
	const en = await kit.start({ language: "en-US", agentId: "en-host", bindProcessState: false });
	const name = "omp-tui-localization-regressions";
	const capture = (session: typeof zh) => {
		const events: Extract<AgentSessionEvent, { type: "notice" }>[] = [];
		const off = session.subscribe(event => {
			if (event.type === "notice") events.push(event);
		});
		try {
			emitSessionNotice(
				session,
				"info",
				{
					key: "sessionNotice.learn.summary",
					parts: {
						actions: [
							{ key: "sessionNotice.learn.created", values: { name } },
							{ key: "sessionNotice.learn.separator" },
							{ key: "sessionNotice.learn.updated", values: { name: "{raw}" } },
							{ key: "sessionNotice.learn.separator" },
							{ key: "sessionNotice.learn.deleted", values: { name: "old" } },
						],
					},
				},
				"auto-learn",
			);
			session.emitNotice("warning", 'Created "other".', "external-package");
			return events;
		} finally {
			off();
		}
	};
	const [local, external] = withLocale("en-US", () => capture(zh));
	const [english] = withLocale("zh-Hans", () => capture(en));
	expect(english.message).toBe(`Created "${name}", Updated "{raw}", Deleted "old".`);
	const body = `已创建技能“${name}”，已更新技能“{raw}”，已删除技能“old”。`;
	const frames: unknown[] = [];
	new RpcSessionEventForwarder(frame => frames.push(frame)).forward(local);
	expect(frames).toEqual([{ type: "notice", source: "auto-learn", level: "info", message: body }]);
	const ctx = createInteractiveModeContext();
	const controller = new EventController(ctx);
	try {
		await withLocale("zh-Hans", async () => {
			await controller.handleEvent(fromThreadNotice(structuredClone(toThreadNotice(english))));
			expect(ctx.showStatus).toHaveBeenCalledWith(`自动学习：${body}`, undefined);
			await controller.handleEvent(external);
			expect(ctx.showWarning).toHaveBeenCalledWith('external-package: Created "other".');
		});
	} finally {
		controller.dispose();
	}
});

it("rerenders worker notices in the receiving TUI and preserves external messages", async () => {
	const messages: Extract<AgentSessionEvent, { type: "notice" }>[] = [];
	const host: Parameters<typeof emitLocalizedNotice>[0] = {
		emitNotice(level, message, source, presentation) {
			messages.push(noticeEvent({ type: "notice", level, message, source }, presentation));
		},
	};
	const ctx = createInteractiveModeContext();
	const controller = new EventController(ctx);
	try {
		emitLocalizedNotice(host, "info", "sessionNotice.settings.deferred");
		emitLocalizedNotice(host, "warning", "sessionNotice.scheduled", { id: 12, error: "bad {name}" }, "schedule");
		emitLocalizedNotice(host, "error", "sessionNotice.settings.toolsFailed", { error: "ENOENT /tmp/x" });
		const original = JSON.parse(JSON.stringify(messages[0]));
		expect(original).toEqual({
			type: "notice",
			level: "info",
			message: expect.stringContaining("Settings change applies to the model's context"),
		});
		await withLocale("zh-Hans", async () => {
			for (const event of messages)
				await controller.handleEvent(fromThreadNotice(structuredClone(toThreadNotice(event))));
			expect(ctx.showStatus).toHaveBeenCalledWith(
				expect.stringContaining("设置变更将在下次刷新模型上下文时生效"),
				undefined,
			);
			expect(ctx.showWarning).toHaveBeenCalledWith("定时任务：定时提示 #12 执行失败：bad {name}");
			expect(ctx.showError).toHaveBeenCalledWith("应用工具设置失败：ENOENT /tmp/x");
			await controller.handleEvent(original);
			expect(ctx.showStatus).toHaveBeenLastCalledWith(original.message, undefined);
		});
		await withLocale("en-US", () => controller.handleEvent(messages[0]));
		expect(ctx.showStatus).toHaveBeenLastCalledWith(original.message, undefined);
	} finally {
		controller.dispose();
	}
});

it("localizes bundled and opted-in descriptions, preserving overridden commands and English search", () => {
	const command = { name: "review", description: "My review", execute: vi.fn() };
	const files = { name: "init", source: "bundled", description: "Generate AGENTS.md for current codebase" };
	const extension = { description: "Resource ledger", descriptionTranslations: { "zh-Hans": "资源台账" } };
	withLocale("zh-Hans", () => {
		expect(fileDescription(files).description).toBe("为当前代码库生成 AGENTS.md");
		expect(fileDescription({ ...files, source: "user" }).description).toBe(files.description);
		expect(customDescription({ source: "project", command }).description).toBe("My review（项目）");
		for (const [name, phrase] of [
			["annotate", "批注"],
			["review", "交互式代码审查"],
			["green", "CI 失败"],
		]) {
			const shown = customDescription({ source: "bundled", command: { ...command, name } });
			expect(shown.description).toContain(phrase);
			expect(shown.description).toContain("（内置）");
		}
		expect(extensionDescription(extension)).toEqual({
			description: "资源台账",
			searchDescriptions: ["resource ledger"],
		});
		expect(extensionDescription({ description: "Other resources" }).description).toBe("Other resources");
	});
	withLocale("en-US", () => {
		expect(extensionDescription(extension)).toEqual({
			description: "Resource ledger",
			searchDescriptions: ["资源台账"],
		});
		expect(fileDescription(files).searchDescriptions).toContain("为当前代码库生成 agents.md");
		expect(customDescription({ source: "bundled", command }).searchDescriptions).toContain("启动交互式代码审查");
	});
});
