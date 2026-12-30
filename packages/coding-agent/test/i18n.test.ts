import { expect, it, spyOn } from "bun:test";
import { TempDir } from "@oh-my-pi/pi-utils";
import { translate, uiLocale, withLocale } from "@oh-my-pi/pi-utils/i18n";
import { resolveLocale } from "@oh-my-pi/pi-utils/locale";
import { Settings } from "../src/config/settings";
import { createSettingsHost } from "../src/config/settings-ui";
import {
	effectiveLocale,
	installedLanguages,
	invocationLanguage,
	loadLanguage,
	normalizeLanguage,
	parseCatalogJson,
} from "../src/i18n/loader";
import { bindLanguage, extensionLanguage, refreshLanguage, saveLanguage } from "../src/i18n/service";
import * as system from "../src/i18n/system-language";
import { BUILTIN_SLASH_COMMANDS, BUILTIN_SLASH_COMMAND_DEFS } from "../src/slash-commands/builtin-registry";

it("uses the display language only for automatic selection and falls back to Intl when unavailable", () => {
	const read = spyOn(system, "systemLanguage").mockReturnValue("zh-Hans-CN");
	try {
		expect(effectiveLocale("en-US")).toBe("en-US");
		expect(effectiveLocale("fr-CA")).toBe("fr-CA");
		expect(read).not.toHaveBeenCalled();
		expect(effectiveLocale("auto")).toBe("zh-Hans");
		read.mockReturnValue("zh-Hant-HK");
		expect(effectiveLocale("auto")).toBe("zh-Hant");
		read.mockReturnValue(undefined);
		expect(effectiveLocale("auto")).toBe(resolveLocale(Intl.DateTimeFormat().resolvedOptions().locale));
	} finally {
		read.mockRestore();
	}
});

it("honors Linux message locale precedence and skips empty variables", () => {
	const env = { LC_ALL: "C", LC_MESSAGES: "fr_CA.UTF-8", LANG: "zh_CN.UTF-8" };
	const selected = () => resolveLocale("auto", system.systemLanguage("linux", env));
	expect(selected()).toBe("en-US");
	env.LC_ALL = "";
	expect(selected()).toBe("fr-CA");
	env.LC_MESSAGES = "";
	expect(selected()).toBe("zh-Hans");
});

if (process.platform === "win32" || process.platform === "darwin") {
	it("reads a native language tag even when the terminal requests a different language", () => {
		const first = system.systemLanguage();
		expect(first).toMatch(/^[a-z]{2,8}(?:[-_][\w]+)*$/i);
		const other = first === "fr-CA" ? "en-US" : "fr-CA";
		expect(system.systemLanguage(process.platform, { LC_ALL: other, LANG: other })).toBe(first);
	});
}

it("normalizes OS locales without sending Traditional Chinese readers to Simplified Chinese", () => {
	for (const tag of ["zh", "zh_CN.UTF-8", "zh-SG", "zh-Hans-TW"]) expect(resolveLocale("auto", tag)).toBe("zh-Hans");
	for (const tag of ["zh-TW", "zh-HK", "zh-Hant-CN"]) expect(resolveLocale("auto", tag)).toBe("zh-Hant");
	for (const tag of ["C.UTF-8", "POSIX", "not a locale"]) expect(resolveLocale("auto", tag)).toBe("en-US");
	expect(withLocale("zh-HK", () => translate("example", "Settings", "设置"))).toBe("Settings");
	expect(() => normalizeLanguage("../de")).toThrow();
});

it("keeps overlapping callbacks, nested scopes and extension labels with the correct profile", async () => {
	const gate = Promise.withResolvers<void>();
	const read = () => translate("extensions.demo.read", "Read {name}", "读取 {name}", { name: "$&{name}" });
	const guest = withLocale(
		{ current: { locale: "fr", messages: new Map([["extensions.demo.read", "Lire {name}"]]) } },
		async () => {
			const extension = extensionLanguage();
			await gate.promise;
			expect(read()).toBe("Lire $&{name}");
			return extension;
		},
	);
	await withLocale("zh-CN", async () => {
		gate.resolve();
		const extension = await guest;
		expect(extension.translate("demo.read", "Read {name}", { name: "A" })).toBe("Lire A");
		expect(withLocale("en", read)).toBe("Read $&{name}");
		expect(read()).toBe("读取 $&{name}");
	});
});

it("merges a regional override, ignores protected or mismatched translations and fails closed on invalid files", async () => {
	await using dir = TempDir.createSync("omp-language-pack-");
	const write = (locale: string, messages: Record<string, string>) =>
		Bun.write(dir.join("locales", `${locale}.json`), JSON.stringify({ schemaVersion: 1, locale, messages }));
	await write("fr", { one: "{n} fichier", two: "Dossier" });
	await write("fr-CA", {
		two: "Répertoire",
		bad: "{unexpected}",
		"approval.dialog.deny": "OK",
		"settings.tools.approvalMode.label": "Safe",
	});
	const current = await loadLanguage("fr-CA", dir.path());
	withLocale({ current }, () => {
		expect(translate("one", "{n} file", undefined, { n: 1 })).toBe("1 fichier");
		expect(translate("two", "Folder")).toBe("Répertoire");
		expect(translate("bad", "{n} jobs", undefined, { n: 2 })).toBe("2 jobs");
		expect(translate("approval.dialog.deny", "Deny")).toBe("Deny");
		expect(translate("settings.tools.approvalMode.label", "Approval")).toBe("Approval");
	});
	expect(await installedLanguages(dir.path())).toEqual(["fr", "fr-CA"]);
	expect(() => parseCatalogJson('{"x":"a","\\u0078":"b"}')).toThrow("Duplicate");
	await write("fr", { one: "\x1b[2J" });
	await expect(loadLanguage("fr", dir.path())).rejects.toThrow("Cannot load");
});

it("refreshes a mounted settings host and slash descriptions without mutating command metadata or discarding a valid pack", async () => {
	await using dir = TempDir.createSync("omp-language-refresh-");
	const agentDir = dir.join("profile");
	const settings = await Settings.loadIsolated({ agentDir, cwd: dir.join("project") });
	const command = BUILTIN_SLASH_COMMANDS.find(cmd => cmd.name === "settings")!;
	const raw = BUILTIN_SLASH_COMMAND_DEFS.find(cmd => cmd.name === "settings")!;
	const scope = { current: await loadLanguage("en", agentDir) };
	await withLocale(scope, async () => {
		const host = createSettingsHost();
		const label = () => host.entries.find(e => e.path === "display.language")?.ui?.label;
		const initial = label();
		const updates: string[] = [];
		const unbind = bindLanguage(
			settings,
			() => updates.push(uiLocale()),
			message => {
				throw new Error(message);
			},
		);
		try {
			await saveLanguage(settings, "zh_CN");
			expect(label()).toBe("界面语言");
			expect(command.description).not.toBe(raw.description);
			expect(raw.description).toBe("Open settings menu");
			const file = dir.join("profile", "locales", "zh-Hans.json");
			await Bun.write(
				file,
				JSON.stringify({
					locale: "zh-Hans",
					schemaVersion: 1,
					messages: { "settings.display.language.label": "语言偏好" },
				}),
			);
			await refreshLanguage(settings, true);
			expect(label()).toBe("语言偏好");
			await Bun.write(file, "{");
			await expect(refreshLanguage(settings, true)).rejects.toThrow("Cannot load");
			expect(label()).toBe("语言偏好");
			await saveLanguage(settings, "en-US");
			expect(updates).toEqual(["zh-Hans", "zh-Hans", "en-US"]);
			expect(label()).toBe(initial);
			expect((await invocationLanguage(undefined, agentDir)).current.locale).toBe("en-US");
		} finally {
			unbind();
		}
	});
});
