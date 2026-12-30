import { translate } from "@oh-my-pi/pi-utils/i18n";
import type { BuiltinToolName, HiddenToolName } from "../tools/builtin-names";
import card from "../ui/tools/card.messages.json" with { type: "json" };
import task from "../ui/tools/task.messages.json" with { type: "json" };

type ToolKey = keyof typeof card | "taskCard.Task";
const titles = {
	read: "toolCard.read",
	bash: "toolCard.bash",
	edit: "toolCard.edit",
	apply_patch: "toolCard.edit",
	changes: "toolCard.edit",
	ast_grep: "toolCard.astGrep",
	ast_edit: "toolCard.astEdit",
	ask: "toolCard.ask",
	debug: "toolCard.debug",
	eval: "toolCard.eval",
	github: "toolCard.github",
	gitlab: "toolCard.gitlab",
	glob: "toolCard.glob",
	grep: "toolCard.grep",
	find: "toolCard.find",
	lsp: "toolCard.lsp",
	checkpoint: "toolCard.checkpoint",
	rewind: "toolCard.rewind",
	context_notes: "toolCard.contextNotes",
	new_context: "toolCard.newContext",
	security_scan: "toolCard.securityScan",
	task: "taskCard.Task",
	wait: "toolCard.wait",
	todo: "toolCard.todo",
	web_search: "toolCard.webSearch",
	write: "toolCard.write",
	memory_edit: "toolCard.memoryEdit",
	retain: "toolCard.retain",
	recall: "toolCard.recall",
	reflect: "toolCard.reflect",
	learn: "toolCard.learn",
	manage_skill: "toolCard.manageSkill",
	yield: "toolCard.submit",
	goal: "toolCard.goal",
	think: "toolCard.think",
	video_read: "toolCard.videoRead",
	generate_media: "toolCard.media",
	propose: "toolCard.propose",
	report_issue: "toolCard.reportIssue",
	resolve: "toolCard.resolve",
	reject: "toolCard.reject",
	init_experiment: "toolCard.initExperiment",
	log_experiment: "toolCard.logExperiment",
	run_experiment: "toolCard.runExperiment",
	update_notes: "toolCard.updateNotes",
	vibe: "toolCard.vibe",
	vibe_spawn: "toolCard.vibeSpawn",
	vibe_send: "toolCard.vibeSend",
	vibe_wait: "toolCard.vibeWait",
	vibe_kill: "toolCard.vibeKill",
	vibe_list: "toolCard.vibeList",
} as const satisfies Record<BuiltinToolName | HiddenToolName, ToolKey> & Record<string, ToolKey>;

/** Display a built-in tool using the caller's original spelling as the English fallback. */
export function toolDisplayName(name: string, fallback = name): string {
	if (!Object.hasOwn(titles, name)) return fallback;
	const key = titles[name as keyof typeof titles];
	const entry = key === "taskCard.Task" ? task[key] : card[key];
	return translate(key, fallback, entry[1]);
}
