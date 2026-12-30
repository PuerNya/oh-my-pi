import { webText, statusText } from "../../locale";
/** `debug` — DAP debugger sessions: launch/attach, breakpoints, stepping, evaluate. */
import type { ReactNode } from "react";
import { Badge, CodeBlock, Kv, KvGrid, PathText, ResultText } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, display, isRecord, normalizeWs, num, str, truncate } from "../util";

/** Session snapshot the TUI renders as its "Session" section (details.snapshot). */
interface SessionSnapshot {
	id: string | null;
	adapter: string | null;
	status: string | null;
	program: string | null;
	stopReason: string | null;
	frameName: string | null;
	sourcePath: string | null;
	line: number | null;
	column: number | null;
	exitCode: number | null;
	needsConfigurationDone: boolean;
}

function snapshotOf(result: ToolRenderProps["result"]): SessionSnapshot | null {
	const rec = detailsRecord(result);
	if (!rec || !isRecord(rec.snapshot)) return null;
	const snap = rec.snapshot;
	const source = isRecord(snap.source) ? snap.source : null;
	return {
		id: str(snap.id) ?? (num(snap.id) !== null ? String(snap.id) : null),
		adapter: str(snap.adapter),
		status: str(snap.status),
		program: str(snap.program),
		stopReason: str(snap.stopReason),
		frameName: str(snap.frameName),
		sourcePath: source ? str(source.path) : null,
		line: num(snap.line),
		column: num(snap.column),
		exitCode: num(snap.exitCode),
		needsConfigurationDone: snap.needsConfigurationDone === true,
	};
}

function actionOf(props: ToolRenderProps): string {
	const action = str(props.args.action) ?? str(detailsRecord(props.result)?.action);
	return action ? action.replace(/_/g, " ") : "request";
}

/** Mirrors the TUI's summarizeDebugCall target priority. */
function targetTextOf(args: Record<string, unknown>): string | null {
	return (
		str(args.function) ??
		str(args.expression) ??
		str(args.command) ??
		str(args.memory_reference) ??
		str(args.instruction_reference) ??
		str(args.data_id) ??
		str(args.name)
	);
}

function Summary(props: ToolRenderProps): ReactNode {
	const { args } = props;
	const program = str(args.program);
	const file = str(args.file);
	const line = num(args.line);
	const target = targetTextOf(args);
	return (
		<>
			<Badge tone="accent">{actionOf(props)}</Badge>
			{program !== null ? (
				<PathText path={program} />
			) : file !== null ? (
				<PathText path={file} from={line ?? undefined} />
			) : target !== null ? (
				<span>{truncate(normalizeWs(target), 80)}</span>
			) : null}
		</>
	);
}

/** Scalar args worth a KvGrid row, in display order (program/file/expression are special-cased). */
const SCALAR_ARGS: ReadonlyArray<readonly [key: string, label: Parameters<typeof webText>[0]]> = [
	["adapter", "collab.card.debug.adapter"],
	["cwd", "collab.card.debug.cwd"],
	["function", "collab.card.debug.function"],
	["name", "collab.card.debug.name"],
	["condition", "collab.card.debug.condition"],
	["hit_condition", "collab.card.debug.hitCondition"],
	["context", "collab.card.debug.context"],
	["frame_id", "collab.card.debug.frameId"],
	["scope_id", "collab.card.debug.scopeId"],
	["variable_ref", "collab.card.debug.variableRef"],
	["pid", "collab.card.debug.pid"],
	["host", "collab.card.debug.host"],
	["port", "collab.card.debug.port"],
	["levels", "collab.card.debug.levels"],
	["memory_reference", "collab.card.debug.memoryRef"],
	["instruction_reference", "collab.card.debug.instructionRef"],
	["instruction_count", "collab.card.debug.instructionCount"],
	["instruction_offset", "collab.card.debug.instructionOffset"],
	["offset", "collab.card.debug.offset"],
	["count", "collab.card.debug.count"],
	["data", "collab.card.debug.data"],
	["data_id", "collab.card.debug.dataId"],
	["access_type", "collab.card.debug.access"],
	["command", "collab.card.debug.command"],
	["resolve_symbols", "collab.card.debug.resolveSymbols"],
	["allow_partial", "collab.card.debug.allowPartial"],
	["start_module", "collab.card.debug.startModule"],
	["module_count", "collab.card.debug.moduleCount"],
	["timeout", "collab.card.debug.timeout"],
];

function Body(props: ToolRenderProps): ReactNode {
	const { args, result } = props;
	const program = str(args.program);
	const file = str(args.file);
	const line = num(args.line);
	const expression = str(args.expression);
	const programArgs = Array.isArray(args.args) ? args.args.filter(a => typeof a === "string") : [];

	const argRows: ReactNode[] = [];
	if (program !== null) {
		argRows.push(
			<Kv key="program" k={webText("collab.card.program")}>
				<PathText path={program} />
			</Kv>,
		);
	}
	if (programArgs.length > 0) {
		argRows.push(
			<Kv key="args" k={webText("collab.card.args")}>
				{truncate(programArgs.join(" "), 160)}
			</Kv>,
		);
	}
	if (file !== null) {
		argRows.push(
			<Kv key="file" k={webText("collab.card.file")}>
				<PathText path={file} from={line ?? undefined} />
			</Kv>,
		);
	} else if (line !== null) {
		argRows.push(
			<Kv key="line" k={webText("collab.card.line")}>
				{line}
			</Kv>,
		);
	}
	for (const [key, label] of SCALAR_ARGS) {
		const value = args[key];
		if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
		argRows.push(
			<Kv key={key} k={webText(label)}>
				{truncate(display(value), 120)}
			</Kv>,
		);
	}

	let customArgsJson = "";
	if (isRecord(args.arguments)) {
		try {
			customArgsJson = JSON.stringify(args.arguments, null, 2) ?? "";
		} catch {
			customArgsJson = "";
		}
	}

	const snapshot = snapshotOf(result);
	return (
		<>
			{argRows.length > 0 && <KvGrid>{argRows}</KvGrid>}
			{expression !== null && <CodeBlock code={expression} title={webText("collab.card.expression")} maxLines={8} />}
			{customArgsJson && (
				<CodeBlock code={customArgsJson} lang="json" title={webText("collab.card.arguments")} maxLines={10} />
			)}
			{snapshot && (
				<KvGrid>
					{snapshot.id !== null && <Kv k={webText("collab.card.session")}>{snapshot.id}</Kv>}
					{snapshot.adapter !== null && <Kv k={webText("collab.card.adapter")}>{snapshot.adapter}</Kv>}
					{snapshot.status !== null && (
						<Kv k={webText("collab.card.status")}>
							<Badge tone={snapshot.status === "exited" ? "warn" : "ok"}>{statusText(snapshot.status)}</Badge>
						</Kv>
					)}
					{snapshot.program !== null && (
						<Kv k={webText("collab.card.program")}>
							<PathText path={snapshot.program} />
						</Kv>
					)}
					{snapshot.stopReason !== null && <Kv k={webText("collab.card.stopReason")}>{snapshot.stopReason}</Kv>}
					{snapshot.frameName !== null && <Kv k={webText("collab.card.frame")}>{snapshot.frameName}</Kv>}
					{snapshot.sourcePath !== null && snapshot.line !== null && (
						<Kv k={webText("collab.card.location")}>
							<PathText
								path={snapshot.sourcePath}
								sel={snapshot.column !== null ? `${snapshot.line}:${snapshot.column}` : String(snapshot.line)}
							/>
						</Kv>
					)}
					{snapshot.exitCode !== null && <Kv k={webText("collab.card.exitCode")}>{snapshot.exitCode}</Kv>}
					{snapshot.needsConfigurationDone && (
						<Kv k={webText("collab.card.configuration")}>
							{webText("collab.card.pendingConfigurationDoneSetBreakpointsThenContinue")}
						</Kv>
					)}
				</KvGrid>
			)}
			<ResultText result={result} maxLines={10} />
		</>
	);
}

export const debugRenderer: ToolRenderer = { Summary, Body };
