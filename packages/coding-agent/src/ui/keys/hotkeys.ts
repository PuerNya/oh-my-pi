/**
 * The `/hotkeys` reference: the composer's fixed editing keys and every app
 * action with the keys the user's bindings give it, as markdown tables
 * (Navigation, Editing, Other). Unbound actions read `Disabled`.
 */
import type { Keybinding } from "../../config/keybindings/app-keybindings";
import { canonicalKeyId } from "../../config/keybindings/key-id";
import type { KeybindingsManager } from "../../config/keybindings/keybindings";
import { keyHintPlatform } from "@oh-my-pi/pi-tui/theme/keys";
import { formatKeyHint, formatKeyHints } from "./hints";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "./hotkeys.messages.json" with { type: "json" };

const t = defineMessages(messages);

/** One piece of a shortcut cell: key alternatives (ids like `ctrl+r`; none: unbound), a typed token (`#<number>`), or prose. */
export type HotkeyPart = { readonly keys: readonly string[] } | { readonly token: string } | { readonly text: string };

/** One shortcut: its cell parts and what it does (backticks mark code). */
export interface HotkeyRow {
	readonly keys: readonly HotkeyPart[];
	readonly action: string;
}

/** A titled group of shortcuts. */
export interface HotkeyGroup {
	readonly title: string;
	readonly rows: readonly HotkeyRow[];
}

function cell(part: HotkeyPart): string {
	if ("text" in part) return part.text;
	if ("token" in part) return `\`${part.token}\``;
	return `\`${part.keys.length > 0 ? formatKeyHints(part.keys) : t("ui.hotkeys.disabled")}\``;
}

/** The shortcut groups (Navigation, Editing, Other), built from the effective bindings. */
export function hotkeyGroups(keybindings: KeybindingsManager): HotkeyGroup[] {
	const isMac = keyHintPlatform() === "darwin";
	const act = (action: Keybinding): HotkeyPart => ({ keys: keybindings.keysFor(action) });
	const keys = (...ids: string[]): HotkeyPart => ({ keys: ids });
	// The composer tests the chord pressed: an exit key also bound to forward delete deletes while
	// the prompt holds a draft, any other exit key quits. Mixed bindings get one row per behavior.
	const deleteIds = new Set(keybindings.keysFor("tui.editor.deleteCharForward").map(canonicalKeyId));
	const exitKeys = keybindings.keysFor("app.exit");
	const deletingExitKeys = exitKeys.filter(key => deleteIds.has(canonicalKeyId(key)));
	const quittingExitKeys = exitKeys.filter(key => !deleteIds.has(canonicalKeyId(key)));
	const exitRows: HotkeyRow[] = [];
	if (deletingExitKeys.length > 0)
		exitRows.push({
			keys: [{ keys: deletingExitKeys }],
			action: t("ui.hotkeys.deleteExit"),
		});
	if (quittingExitKeys.length > 0 || deletingExitKeys.length === 0)
		exitRows.push({ keys: [{ keys: quittingExitKeys }], action: t("ui.hotkeys.exit") });
	const pushToTalk = keybindings.keysFor("app.stt.pushToTalk").length > 0;
	return [
		{
			title: t("ui.hotkeys.navigation"),
			rows: [
				{
					keys: [keys("up", "down", "left", "right")],
					action: t("ui.hotkeys.browse", { key: formatKeyHint("up") }),
				},
				{ keys: [keys("alt+left", "alt+right")], action: t("ui.hotkeys.word") },
				{
					keys: [isMac ? keys("ctrl+a", "home", "super+left") : keys("ctrl+a", "home")],
					action: t("ui.hotkeys.start"),
				},
				{
					keys: [isMac ? keys("ctrl+e", "end", "super+right") : keys("ctrl+e", "end")],
					action: t("ui.hotkeys.end"),
				},
			],
		},
		{
			title: t("ui.hotkeys.editing"),
			rows: [
				{ keys: [keys("enter")], action: t("ui.hotkeys.send") },
				{ keys: [keys("shift+enter", "alt+enter")], action: t("ui.hotkeys.newline") },
				{ keys: [keys("ctrl+w", "alt+backspace")], action: t("ui.hotkeys.deleteWord") },
				{ keys: [keys("ctrl+u")], action: t("ui.hotkeys.deleteStart") },
				{ keys: [keys("ctrl+k")], action: t("ui.hotkeys.deleteEnd") },
				{ keys: [act("app.clipboard.copyLine")], action: t("ui.hotkeys.copyLine") },
				{ keys: [act("app.clipboard.copyPrompt")], action: t("ui.hotkeys.copyPrompt") },
			],
		},
		{
			title: t("ui.hotkeys.other"),
			rows: [
				{ keys: [keys("tab")], action: t("ui.hotkeys.complete") },
				{ keys: [act("app.interrupt")], action: t("ui.hotkeys.interrupt") },
				{ keys: [act("app.clear")], action: t("ui.hotkeys.clear") },
				...exitRows,
				{ keys: [act("app.suspend")], action: t("ui.hotkeys.suspend") },
				{ keys: [act("app.display.reset")], action: t("ui.hotkeys.reset") },
				{
					keys: [act("app.transcript.pageUp"), { text: " / " }, act("app.transcript.pageDown")],
					action: t("ui.hotkeys.page"),
				},
				{
					keys: [act("app.transcript.top"), { text: " / " }, act("app.transcript.bottom")],
					action: t("ui.hotkeys.edges"),
				},
				{ keys: [act("app.transcript.search")], action: t("ui.hotkeys.find") },
				{ keys: [act("app.transcript.copySelection")], action: t("ui.hotkeys.copySelection") },
				{ keys: [act("app.thinking.cycle")], action: t("ui.hotkeys.effort") },
				{ keys: [act("app.model.cycleForward")], action: t("ui.hotkeys.cycle") },
				{ keys: [act("app.model.cycleBackward")], action: t("ui.hotkeys.reverse") },
				{ keys: [act("app.model.selectTemporary")], action: t("ui.hotkeys.temporary") },
				{ keys: [act("app.model.select")], action: t("ui.hotkeys.roles") },
				{ keys: [act("app.plan.toggle")], action: t("ui.hotkeys.plan") },
				{ keys: [act("app.history.search")], action: t("ui.hotkeys.history") },
				{ keys: [act("app.tools.expand")], action: t("ui.hotkeys.expand") },
				{ keys: [act("app.btw.fold")], action: t("ui.hotkeys.aside") },
				{ keys: [keys("tab")], action: t("ui.hotkeys.fold") },
				{ keys: [act("app.tools.toggleVisibility")], action: t("ui.hotkeys.tools") },
				{
					keys: [act("app.links.hint")],
					action: t("ui.hotkeys.links"),
				},
				{ keys: [act("app.ask.hide")], action: t("ui.hotkeys.ask") },
				{ keys: [act("app.ask.note")], action: t("ui.hotkeys.note") },
				{ keys: [act("app.approval.approve")], action: t("ui.hotkeys.approve") },
				{ keys: [act("app.thinking.toggle")], action: t("ui.hotkeys.thinking") },
				{ keys: [act("app.editor.external")], action: t("ui.hotkeys.edit") },
				{ keys: [act("app.local.open")], action: t("ui.hotkeys.open") },
				{ keys: [act("app.retry")], action: t("ui.hotkeys.retry") },
				{ keys: [act("app.clipboard.pasteImage")], action: t("ui.hotkeys.paste") },
				{
					keys: pushToTalk
						? [{ text: t("ui.hotkeys.hold") }, act("app.stt.pushToTalk")]
						: [act("app.stt.pushToTalk")],
					action: pushToTalk ? t("ui.hotkeys.speech") : t("ui.hotkeys.noSpeech"),
				},
				{ keys: [act("app.live.toggle")], action: t("ui.hotkeys.live") },
				{
					keys: [
						act("app.agents.hub"),
						{ text: " / " },
						act("app.session.observe"),
						{ text: t("ui.hotkeys.double") },
						keys("left"),
						{ text: t("ui.hotkeys.empty") },
					],
					action: t("ui.hotkeys.hub"),
				},
				{ keys: [{ token: "#<number>" }], action: t("ui.hotkeys.reference") },
				{
					keys: [{ token: "#" }, { text: " / " }, { token: "#<text>" }],
					action: t("ui.hotkeys.prompt"),
				},
				{ keys: [{ token: "/" }], action: t("ui.hotkeys.slash") },
				{ keys: [{ token: "!" }], action: t("ui.hotkeys.bash") },
				{ keys: [{ token: "!!" }], action: t("ui.hotkeys.bashExcluded") },
				{ keys: [{ token: "$" }], action: t("ui.hotkeys.python") },
				{ keys: [{ token: "$$" }], action: t("ui.hotkeys.pythonExcluded") },
			],
		},
	];
}

/** The hotkey reference as markdown tables, platform- and binding-aware. */
export function buildHotkeysMarkdown(keybindings: KeybindingsManager): string {
	const lines: string[] = [];
	for (const [index, group] of hotkeyGroups(keybindings).entries()) {
		if (index > 0) lines.push("");
		lines.push(`**${group.title}**`, `| ${t("ui.hotkeys.key")} | ${t("ui.hotkeys.action")} |`, "|-----|--------|");
		for (const row of group.rows) lines.push(`| ${row.keys.map(cell).join("")} | ${row.action} |`);
	}
	return lines.join("\n");
}
