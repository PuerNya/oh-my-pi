import * as path from "node:path";
import { protectedMessage } from "@oh-my-pi/pi-utils/i18n";
import { messageSignature } from "@oh-my-pi/pi-utils/locale";
import { syncInstallerMessages } from "../../../scripts/gen-installer-messages";
import { orderedSettings } from "../src/config/all-settings";
import { normalizeLanguage, parseCatalogJson, parseLanguagePack } from "../src/i18n/loader";
import { BUILTIN_SLASH_COMMAND_DEFS } from "../src/slash-commands/builtin-registry";
import { formatKeyHint } from "../src/ui/keys/hints";

const root = path.resolve(import.meta.dir, "../../..");
const [action, file] = Bun.argv.slice(2).filter(arg => arg !== "--");
const english = new Map<string, string>();
const chinese = new Map<string, string>();
const modules = new Map<string, string>();
const external = new Set<string>();

function add(module: string, key: string, source: string, exposed = true) {
	if (!source?.trim()) throw new Error(`Missing English source: ${key}`);
	if (english.has(key)) throw new Error(`Duplicate source: ${key}`);
	english.set(key, source);
	modules.set(key, module);
	if (exposed && !protectedMessage(key)) external.add(key);
}
function translated(key: string, text: unknown) {
	if (typeof text !== "string" || !text.trim()) throw new Error(`Invalid translation: ${key}`);
	if (chinese.has(key)) throw new Error(`Duplicate translation: ${key}`);
	chinese.set(key, text);
}
async function catalog(name: string) {
	return parseCatalogJson(await Bun.file(path.join(root, name)).text());
}

for (const area of [
	"coding-agent/src",
	"utils/src",
	"tui/src",
	"collab-web/src",
	"stats/src/client",
	"browser-relay/extension",
	"../scripts",
]) {
	const dir = path.join(root, "packages", area);
	const web =
		area.startsWith("stats/") ||
		area.startsWith("collab-web/") ||
		area.startsWith("browser-relay/") ||
		area === "../scripts";
	const pattern = area === "../scripts" ? "installer.messages.json" : "**/*.messages.json";
	for await (const name of new Bun.Glob(pattern).scan({ cwd: dir, onlyFiles: true })) {
		const group =
			area === "coding-agent/src"
				? name
						.split(/[\\/]/)
						.slice(0, 2)
						.join("/")
						.replace(/\.messages\.json$/, "")
				: area === "../scripts"
					? "installer"
					: area.split("/")[0];
		for (const [key, pair] of Object.entries(await catalog(path.relative(root, path.join(dir, name))))) {
			if (!Array.isArray(pair) || pair.length > 2 || typeof pair[0] !== "string" || !/^[\w.-]+$/.test(key))
				throw new Error(`Invalid pair in ${name}: ${key}`);
			add(group, key, pair[0], !web);
			if (pair.length === 2) translated(key, pair[1]);
		}
	}
}
for (const section of ["commands", "settings-display", "settings-model", "settings-tools"]) {
	for (const [key, value] of Object.entries(await catalog(`packages/coding-agent/src/i18n/${section}.zh-Hans.json`)))
		translated(key, value);
}
for (const { id, ui, enumValues } of orderedSettings()) {
	if (!ui) continue;
	const prefix = `settings.${id}`;
	const group = `settings/${ui.tab}`;
	add(group, `${prefix}.label`, ui.label);
	add(group, `${prefix}.description`, ui.descriptionTemplate ?? ui.description);
	if (ui.warning) add(group, `${prefix}.warning`, ui.warning);
	if (!ui.options && enumValues)
		for (const value of enumValues) {
			const key = `${prefix}.options.${value}.label`;
			if (chinese.has(key)) add(group, key, value);
		}
	if (!ui.options || ui.options === "runtime") continue;
	for (const option of ui.options) {
		const key = `${prefix}.options.${option.value}`;
		if (option.label !== option.value || chinese.has(`${key}.label`)) add(group, `${key}.label`, option.label);
		if (option.description) add(group, `${key}.description`, option.description);
	}
}
for (const cmd of BUILTIN_SLASH_COMMAND_DEFS) {
	const shortcut =
		cmd.name === "loop"
			? "escape"
			: cmd.name === "switch"
				? "alt+p"
				: cmd.name === "effort"
					? "shift+tab"
					: undefined;
	const prefix = `commands.${cmd.name}`;
	add(
		"commands",
		`${prefix}.description`,
		shortcut ? cmd.description.replace(formatKeyHint(shortcut), "{key}") : cmd.description,
	);
	for (const sub of cmd.subcommands ?? [])
		add("commands", `${prefix}.subcommands.${sub.name.replaceAll(" ", ".")}.description`, sub.description);
}

function validate(messages: ReadonlyMap<string, string>) {
	const invalid: string[] = [];
	for (const [key, text] of messages) {
		const source = english.get(key);
		if (source === undefined) {
			console.warn(`Removed or unknown: ${key}`);
			continue;
		}
		if (messageSignature(text) !== messageSignature(source)) invalid.push(key);
	}
	if (invalid.length) throw new Error(`Parameter mismatch: ${invalid.join(", ")}`);
}
validate(chinese);
const keys = [...external].sort();
if (action === "generate") {
	await syncInstallerMessages(false);
	const messages = Object.fromEntries(keys.map(key => [key, english.get(key)]));
	const text = JSON.stringify({ schemaVersion: 1, locale: "en-US", name: "English", messages }, null, "\t") + "\n";
	if (file) await Bun.write(file, text);
	else process.stdout.write(text);
} else if (action === "diff") {
	if (!file) throw new Error("Pass the English template generated before updating the source");
	const before = parseLanguagePack(parseCatalogJson(await Bun.file(file).text()), "en-US");
	for (const key of keys) {
		if (!before.has(key)) console.log(`New: ${key}`);
		else if (before.get(key) !== english.get(key)) console.log(`Changed source: ${key}`);
	}
	for (const key of before.keys()) if (!external.has(key)) console.log(`Removed: ${key}`);
} else if (action === "coverage" || action === "check") {
	if (action === "check") await syncInstallerMessages(true);
	let translations: ReadonlyMap<string, string> = chinese;
	if (file) {
		const pack = parseCatalogJson(await Bun.file(file).text());
		if (typeof pack.locale !== "string") throw new Error("Missing pack locale");
		translations = parseLanguagePack(pack, normalizeLanguage(pack.locale));
		validate(translations);
	}
	const groups = new Map<string, { total: number; done: number }>();
	let missing = 0;
	for (const key of file ? keys : english.keys()) {
		const group = modules.get(key)!;
		const counts = groups.get(group) ?? { done: 0, total: 0 };
		counts.total++;
		if (translations.has(key)) counts.done++;
		else {
			missing++;
			if (!file && action === "check") console.warn(`English fallback: ${key}`);
		}
		groups.set(group, counts);
	}
	if (action === "coverage")
		for (const [group, { done, total }] of [...groups].sort(([a], [b]) => a.localeCompare(b)))
			console.log(`${group}: ${done}/${total}`);
	console.log(`${file ? keys.length : english.size} messages, ${missing} English fallbacks`);
} else throw new Error("Expected generate, check, diff or coverage");
