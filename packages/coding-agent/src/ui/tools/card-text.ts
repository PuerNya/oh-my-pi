import { formatBytes, spillUrl } from "@oh-my-pi/pi-utils";
import { defineMessages, translate } from "@oh-my-pi/pi-utils/i18n";
import type { OutputMeta, SourceMeta, TruncationMeta } from "../../tools/output-meta-format";
import copy from "./card.messages.json" with { type: "json" };

export const cardText = defineMessages(copy);

export function cardAction(tool: "lsp" | "debug", action: string, fallback: string): string {
	const key = `toolCard.${tool}.${action}`;
	if (!Object.hasOwn(copy, key)) return fallback;
	return translate(key, fallback, copy[key as keyof typeof copy][1]);
}

const quantities: Readonly<Record<string, keyof typeof copy>> = {
	file: "toolCard.count.file",
	files: "toolCard.count.filePlural",
	line: "toolCard.count.line",
	lines: "toolCard.count.linePlural",
	match: "toolCard.count.match",
	matches: "toolCard.count.matchPlural",
	replacement: "toolCard.count.replacement",
	replacements: "toolCard.count.replacementPlural",
	hit: "toolCard.count.hit",
	hits: "toolCard.count.hitPlural",
	item: "toolCard.count.item",
	items: "toolCard.count.itemPlural",
	field: "toolCard.count.field",
	fields: "toolCard.count.fieldPlural",
	question: "toolCard.count.question",
	questions: "toolCard.count.questionPlural",
	card: "toolCard.count.card",
	cards: "toolCard.count.cardPlural",
	agent: "toolCard.count.agent",
	agents: "toolCard.count.agentPlural",
	"running agent": "toolCard.count.running_agent",
	"running agents": "toolCard.count.running_agentPlural",
	wait: "toolCard.count.wait",
	waits: "toolCard.count.waitPlural",
	task: "toolCard.count.task",
	tasks: "toolCard.count.taskPlural",
	job: "toolCard.count.job",
	jobs: "toolCard.count.jobPlural",
	conflict: "toolCard.count.conflict",
	conflicts: "toolCard.count.conflictPlural",
	"elided span": "toolCard.count.elided_span",
	"elided spans": "toolCard.count.elided_spanPlural",
	"parse issue": "toolCard.count.parse_issue",
	"parse issues": "toolCard.count.parse_issuePlural",
	"earlier line": "toolCard.count.earlier_line",
	"earlier lines": "toolCard.count.earlier_linePlural",
	error: "toolCard.count.error",
	errors: "toolCard.count.errorPlural",
	warning: "toolCard.count.warning",
	warnings: "toolCard.count.warningPlural",
	hint: "toolCard.count.hint",
	hints: "toolCard.count.hintPlural",
	info: "toolCard.count.info",
	infos: "toolCard.count.infoPlural",
	reference: "toolCard.count.reference",
	references: "toolCard.count.referencePlural",
	location: "toolCard.count.location",
	locations: "toolCard.count.locationPlural",
	definition: "toolCard.count.definition",
	definitions: "toolCard.count.definitionPlural",
	implementation: "toolCard.count.implementation",
	implementations: "toolCard.count.implementationPlural",
	diagnostic: "toolCard.count.diagnostic",
	diagnostics: "toolCard.count.diagnosticPlural",
	char: "toolCard.count.char",
	chars: "toolCard.count.charPlural",
	variable: "toolCard.count.variable",
	variables: "toolCard.count.variablePlural",
	output: "toolCard.count.output",
	outputs: "toolCard.count.outputPlural",
	entry: "toolCard.count.entry",
	entries: "toolCard.count.entryPlural",
	loop: "toolCard.count.loop",
	loops: "toolCard.count.loopPlural",
	worker: "toolCard.count.worker",
	workers: "toolCard.count.workerPlural",
	"dropped item": "toolCard.count.dropped_item",
	"dropped items": "toolCard.count.dropped_itemPlural",
	"more match": "toolCard.count.more_match",
	"more matches": "toolCard.count.more_matchPlural",
	"more hit": "toolCard.count.more_hit",
	"more hits": "toolCard.count.more_hitPlural",
	"more file": "toolCard.count.more_file",
	"more files": "toolCard.count.more_filePlural",
	"more line": "toolCard.count.more_line",
	"more lines": "toolCard.count.more_linePlural",
	"more job": "toolCard.count.more_job",
	"more jobs": "toolCard.count.more_jobPlural",
	"more agent": "toolCard.count.more_agent",
	"more agents": "toolCard.count.more_agentPlural",
	"more todo": "toolCard.count.more_todo",
	"more todos": "toolCard.count.more_todoPlural",
	"more active todo": "toolCard.count.more_active_todo",
	"more active todos": "toolCard.count.more_active_todoPlural",
	"more item": "toolCard.count.more_item",
	"more items": "toolCard.count.more_itemPlural",
	"more diagnostic": "toolCard.count.more_diagnostic",
	"more diagnostics": "toolCard.count.more_diagnosticPlural",
	"more source": "toolCard.count.more_source",
	"more sources": "toolCard.count.more_sourcePlural",
	"more replacement": "toolCard.count.more_replacement",
	"more replacements": "toolCard.count.more_replacementPlural",
	"more change": "toolCard.count.more_change",
	"more changes": "toolCard.count.more_changePlural",
};

export function cardQuantity(count: string | number, unit: string): string {
	const key = Object.hasOwn(quantities, unit) ? quantities[unit] : undefined;
	return key ? cardText(key, { count }) : `${count} ${unit}`;
}

export function cardCount(count: number, noun: string, plural = `${noun}s`): string {
	return cardQuantity(count, count === 1 ? noun : plural);
}

const states: Readonly<Record<string, keyof typeof copy>> = {
	running: "toolCard.state.running",
	pending: "toolCard.state.pending",
	cancelled: "toolCard.state.cancelled",
	failed: "toolCard.state.failed",
	completed: "toolCard.state.completed",
	done: "toolCard.state.done",
	exited: "toolCard.state.exited",
	unknown: "toolCard.state.unknown",
	stopped: "toolCard.state.stopped",
	starting: "toolCard.state.starting",
	ready: "toolCard.state.ready",
	background: "toolCard.state.background",
	aborted: "toolCard.state.aborted",
	queued: "toolCard.state.queued",
	timeout: "toolCard.state.timeout",
	"timed-out": "toolCard.state.timed-out",
	success: "toolCard.state.success",
	failure: "toolCard.state.failure",
	idle: "toolCard.state.idle",
	skipped: "toolCard.state.skipped",
	error: "toolCard.state.error",
	waiting: "toolCard.state.waiting",
	in_progress: "toolCard.state.in_progress",
	active: "toolCard.state.active",
	paused: "toolCard.state.paused",
	blocked: "toolCard.state.blocked",
	archived: "toolCard.state.archived",
	abandoned: "toolCard.state.abandoned",
	canceling: "toolCard.state.canceling",
	interrupted: "toolCard.state.interrupted",
};

export function cardState(state: string): string {
	const key = Object.hasOwn(states, state) ? states[state] : undefined;
	return key ? cardText(key) : state;
}

export function formatFullOutputReference(id: string, omitted?: number): string {
	const url = spillUrl(id);
	return omitted && omitted > 0
		? cardText("toolCard.sample", { url, size: formatBytes(omitted) })
		: cardText("toolCard.full", { url });
}

export function formatArtifactErrorNotice(error: NonNullable<OutputMeta["artifactError"]>): string {
	return cardText("toolCard.artifactError", { error });
}

export function formatTruncationMetaNotice(meta: TruncationMeta, source?: SourceMeta): string {
	const { totalLines: total, outputLines: shown, outputBytes, totalBytes, shownRange: range } = meta;
	let notice: string;
	if (meta.direction === "middle") {
		const { headRange: head, tailRange: tail } = meta;
		const omitted = meta.elidedBytes ?? Math.max(0, totalBytes - outputBytes);
		if (head && tail) {
			const count = meta.elidedLines ?? Math.max(0, total - shown);
			notice = cardText(count === 1 ? "toolCard.middleOne" : "toolCard.middle", {
				head: `${head.start}-${head.end}`,
				tail: `${tail.start}-${tail.end}`,
				total,
				count: count.toLocaleString(),
				size: formatBytes(omitted),
			});
		} else if (omitted > 0) {
			notice = cardText(total === 1 ? "toolCard.byteSampleOne" : "toolCard.byteSample", {
				total: total.toLocaleString(),
				size: formatBytes(omitted),
			});
		} else notice = cardText("toolCard.middleHidden", { shown: Math.min(shown, total), total });
	} else if (meta.partialLine) {
		notice = cardText("toolCard.partial", {
			line: range?.start ?? 1,
			shown: formatBytes(outputBytes),
			size: formatBytes(totalBytes),
			total,
		});
	} else {
		notice =
			range && range.end >= range.start
				? cardText("toolCard.range", { start: range.start, end: range.end, total })
				: cardText("toolCard.shown", { shown, total });
		if (meta.truncatedBy === "bytes")
			notice += cardText("toolCard.byteCap", { size: formatBytes(meta.maxBytes ?? outputBytes) });
	}
	if (meta.nextOffset != null && (meta.direction === "middle" || !meta.partialLine))
		notice += cardText("toolCard.next", { offset: meta.nextOffset });
	if (meta.artifactId != null)
		notice +=
			source?.type === "report"
				? cardText("toolCard.reportRef", { url: spillUrl(meta.artifactId), source: source.value })
				: cardText("toolCard.reference", {
						ref: formatFullOutputReference(meta.artifactId, meta.artifactElidedBytes),
					});
	return notice;
}
