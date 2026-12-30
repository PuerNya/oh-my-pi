import { expect, it } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { serviceFacts, serviceView } from "../../../src/ui/tools/proc-read";
import { toolText } from "../../helpers/tool-text";

it("shows the actual hold policy on keyed and legacy services in Chinese", () => {
	withLocale("zh-Hans", () => {
		const base = { state: "ready", startedAt: 0 };
		const keyed = serviceFacts(serviceView({ ...base, key: "svc", policy: { hold: "detached" } }), 1000);
		const legacy = serviceFacts(serviceView({ ...base, name: "svc", persist: true }), 1000);
		expect(keyed).toContain("已分离");
		expect(legacy).toContain("持久运行");
		expect(legacy).not.toContain("已分离");
	});
});

it("keeps the debugger adapter distinct when a language pack gives it the session caption", () => {
	withLocale(
		{
			current: {
				locale: "fr",
				messages: new Map([
					["toolCard.adapter", "Identifiant"],
					["toolCard.session", "Identifiant"],
					["toolCard.sessionId", "N° {id}"],
				]),
			},
		},
		() => {
			const text = toolText({
				name: "debug",
				args: { action: "launch" },
				result: { content: [], details: { snapshot: { id: "run42", adapter: "gdb" } } },
			});
			expect(text).toContain("N° run42");
			expect(text).toContain("Identifiant: gdb");
			expect(text).not.toContain("N° gdb");
		},
	);
});

it("keeps match counts when the scope translation starts with the path placeholder", () => {
	withLocale({ current: { locale: "en-US", messages: new Map([["toolCard.inScope", "{path}"]]) } }, () => {
		const text = toolText({
			name: "grep",
			args: { pattern: "unique", path: "src" },
			result: { content: [], details: { matchCount: 3, fileCount: 2, displayContent: "# a.ts\n*1│unique" } },
		});
		expect(text).toContain("3 matches");
		expect(text).toContain("2 files");
	});
});

it("shows localized truncation on both search cards without dropping counts", () => {
	withLocale("zh-Hans", () => {
		const grep = toolText({
			name: "grep",
			args: { pattern: "match" },
			result: {
				content: [],
				details: { fileCount: 1, matchCount: 1, truncated: true, displayContent: "# example.ts\n*1│match" },
			},
		});
		const glob = toolText({
			name: "glob",
			args: { pattern: "*.ts" },
			result: { content: [], details: { files: ["example.ts"], fileCount: 1, resultLimitReached: 1 } },
		});
		expect(grep).toContain("1 个匹配项");
		expect(glob).toContain("1 个文件");
		for (const result of [grep, glob]) expect(result).toContain("已截断");
	});
});
