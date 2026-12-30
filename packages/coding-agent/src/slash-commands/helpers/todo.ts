import { errorMessage } from "@oh-my-pi/pi-utils";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import type { TodoItem, TodoPhase } from "../../tools/details/todo";
import {
	applyOpsToPhases,
	getLatestTodoPhasesFromEntries,
	markdownToPhases,
	phasesToMarkdown,
	resolveTodoMarkdownPath,
} from "../../tools/todo";
import type { ParsedSlashCommand, SlashCommandResult, SlashCommandRuntime } from "../types";
import { commandConsumed, parseSubcommand, usage } from "./parse";
import copy from "./todo.messages.json" with { type: "json" };

const msg = defineMessages(copy);

type TodoMutationVerb = "done" | "drop" | "rm";

interface TodoTaskMatch {
	task: TodoItem;
	phase: TodoPhase;
}

export function tokenize(input: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let inQuote = false;
	for (let index = 0; index < input.length; index++) {
		const ch = input[index];
		if (ch === "\\" && index + 1 < input.length) {
			current += input[++index];
			continue;
		}
		if (ch === '"') {
			inQuote = !inQuote;
			continue;
		}
		if (!inQuote && /\s/.test(ch)) {
			if (current) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += ch;
	}
	if (current) tokens.push(current);
	return tokens;
}

export function titleCaseWords(text: string): string {
	return text
		.split(/\s+/)
		.filter(Boolean)
		.map(word => word[0].toUpperCase() + word.slice(1))
		.join(" ");
}

/** Capitalize first letter only — keeps acronyms / casing in the rest of the sentence intact. */
export function titleCaseSentence(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return trimmed;
	return trimmed[0].toUpperCase() + trimmed.slice(1);
}

export function findPhaseFuzzy(phases: TodoPhase[], query: string): TodoPhase | undefined {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) return undefined;
	const exact = phases.find(phase => phase.name.toLowerCase() === normalizedQuery);
	if (exact) return exact;
	const prefixMatches = phases.filter(phase => phase.name.toLowerCase().startsWith(normalizedQuery));
	if (prefixMatches.length === 1) return prefixMatches[0];
	const substringMatches = phases.filter(phase => phase.name.toLowerCase().includes(normalizedQuery));
	if (substringMatches.length === 1) return substringMatches[0];
	return undefined;
}

export function findTaskFuzzy(phases: TodoPhase[], query: string): TodoTaskMatch | undefined {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) return undefined;
	const all = phases.flatMap(phase => phase.tasks.map(task => ({ task, phase })));
	const exact = all.find(match => match.task.content.toLowerCase() === normalizedQuery);
	if (exact) return exact;
	const matches = all.filter(match => match.task.content.toLowerCase().includes(normalizedQuery));
	if (matches.length === 1) return matches[0];
	const active = matches.filter(match => match.task.status === "in_progress" || match.task.status === "pending");
	if (active.length === 1) return active[0];
	return undefined;
}

function currentPhases(runtime: SlashCommandRuntime): TodoPhase[] {
	const fromEntries = getLatestTodoPhasesFromEntries(runtime.sessionManager.getBranch());
	return fromEntries.length > 0 ? fromEntries : runtime.session.getTodoPhases();
}

async function handleTodoExportCommand(restArgs: string, runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	const phases = currentPhases(runtime);
	if (phases.length === 0) {
		await runtime.output(msg("slash.todo.nothingToExport"));
		return;
	}
	let target: string;
	try {
		target = resolveTodoMarkdownPath(restArgs, runtime.sessionManager.getCwd());
		await Bun.write(target, phasesToMarkdown(phases));
	} catch (err) {
		return usage(msg("slash.todo.writeFailed", { error: errorMessage(err) }), runtime);
	}
	await runtime.output(msg("slash.todo.written", { target }));
}

async function handleTodoImportCommand(restArgs: string, runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	let target: string;
	let content: string;
	try {
		target = resolveTodoMarkdownPath(restArgs, runtime.sessionManager.getCwd());
		content = await Bun.file(target).text();
	} catch (err) {
		return usage(msg("slash.todo.readFailed", { error: errorMessage(err) }), runtime);
	}
	const { phases, errors } = markdownToPhases(content);
	if (errors.length > 0) return usage(msg("slash.todo.parseFailed", { target, errors: errors.join("\n  ") }), runtime);
	runtime.session.commitTodoPhases(phases);
	const taskCount = phases.reduce((sum, phase) => sum + phase.tasks.length, 0);
	await runtime.output(msg("slash.todo.imported", { phases: phases.length, tasks: taskCount, target }));
}

async function handleTodoAppendCommand(restArgs: string, runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	const tokens = tokenize(restArgs);
	if (tokens.length === 0) return usage(msg("slash.todo.appendUsage"), runtime);
	const phaseName = tokens.length === 1 ? undefined : tokens[0];
	const content = titleCaseSentence(tokens.length === 1 ? tokens[0]! : tokens.slice(1).join(" "));
	const next = currentPhases(runtime).map(phase => ({ ...phase, tasks: phase.tasks.slice() }));
	let targetPhase = phaseName ? findPhaseFuzzy(next, phaseName) : next.at(-1);
	if (!targetPhase) {
		targetPhase = { name: phaseName ? titleCaseWords(phaseName) : "Todos", tasks: [] };
		next.push(targetPhase);
	}
	targetPhase.tasks.push({ content, status: "pending" });
	runtime.session.commitTodoPhases(next);
	await runtime.output(msg("slash.todo.appended", { phase: targetPhase.name, content }));
}

async function handleTodoStartCommand(restArgs: string, runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	if (!restArgs) return usage(msg("slash.todo.startUsage"), runtime);
	const current = currentPhases(runtime);
	const hit = findTaskFuzzy(current, tokenize(restArgs).join(" ") || restArgs);
	if (!hit) return usage(msg("slash.todo.taskMissing", { target: restArgs }), runtime);
	const { phases, errors } = applyOpsToPhases(current, [{ op: "start", task: hit.task.content }]);
	if (errors.length > 0) return usage(errors.join("; "), runtime);
	runtime.session.commitTodoPhases(phases);
	await runtime.output(msg("slash.todo.started", { task: hit.task.content }));
}

const MUTATION_LABELS = {
	done: { all: "slash.todo.done.all", task: "slash.todo.done.task", phase: "slash.todo.done.phase" },
	drop: { all: "slash.todo.drop.all", task: "slash.todo.drop.task", phase: "slash.todo.drop.phase" },
	rm: { all: "slash.todo.rm.all", task: "slash.todo.rm.task", phase: "slash.todo.rm.phase" },
} as const;

async function handleTodoMutationCommand(
	verb: TodoMutationVerb,
	restArgs: string,
	runtime: SlashCommandRuntime,
): Promise<SlashCommandResult> {
	const current = currentPhases(runtime);
	const labels = MUTATION_LABELS[verb];
	const target = restArgs.trim();
	const commit = async (
		{ phases, errors }: { phases: TodoPhase[]; errors: string[] },
		message: string,
	): Promise<SlashCommandResult> => {
		if (errors.length > 0) return usage(errors.join("; "), runtime);
		runtime.session.commitTodoPhases(phases);
		await runtime.output(message);
	};
	if (!target) {
		if (verb === "rm") return commit({ phases: [], errors: [] }, msg(labels.all));
		// The tool refuses a bare done/drop, so every task is named.
		const all = current.flatMap(phase => phase.tasks.map(task => task.content));
		const result =
			all.length > 0 ? applyOpsToPhases(current, [{ op: verb, task: all }]) : { phases: current, errors: [] };
		return commit(result, msg(labels.all));
	}
	const taskHit = findTaskFuzzy(current, target);
	if (taskHit) {
		return commit(
			applyOpsToPhases(current, [{ op: verb, task: taskHit.task.content }]),
			msg(labels.task, { task: taskHit.task.content }),
		);
	}
	const phaseHit = findPhaseFuzzy(current, target);
	if (phaseHit) {
		return commit(
			applyOpsToPhases(current, [{ op: verb, phase: phaseHit.name }]),
			msg(labels.phase, { phase: phaseHit.name }),
		);
	}
	return usage(msg("slash.todo.targetMissing", { target }), runtime);
}

async function dispatchTodo(trimmed: string, runtime: SlashCommandRuntime): Promise<SlashCommandResult> {
	if (!trimmed) {
		const phases = currentPhases(runtime);
		await runtime.output(phases.length === 0 ? msg("slash.todo.emptyHint") : phasesToMarkdown(phases).trimEnd());
		return;
	}
	const { verb, rest } = parseSubcommand(trimmed);
	switch (verb) {
		case "copy": {
			const phases = currentPhases(runtime);
			const markdown = phases.length === 0 ? "" : phasesToMarkdown(phases).trimEnd();
			await runtime.output(msg("slash.todo.copy", { markdown: markdown || msg("slash.todo.empty") }));
			return;
		}
		case "export":
			return handleTodoExportCommand(rest, runtime);
		case "import":
			return handleTodoImportCommand(rest, runtime);
		case "append":
			return handleTodoAppendCommand(rest, runtime);
		case "start":
			return handleTodoStartCommand(rest, runtime);
		case "done":
		case "drop":
		case "rm":
			return handleTodoMutationCommand(verb, rest, runtime);
		case "edit":
			return usage(msg("slash.todo.edit"), runtime);
		case "expand":
		case "collapse":
			return usage(msg("slash.todo.hud", { verb }), runtime);
		case "help":
		case "?":
			await runtime.output(msg("slash.todo.help"));
			return;
		default:
			return usage(msg("slash.todo.unknown"), runtime);
	}
}

/** ACP/text-mode `/todo` handler. Shared by both dispatchers via the spec. */
export async function handleTodoAcp(
	command: ParsedSlashCommand,
	runtime: SlashCommandRuntime,
): Promise<SlashCommandResult> {
	return (await dispatchTodo(command.args.trim(), runtime)) ?? commandConsumed();
}
