import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import copy from "./convert-aot.messages.json" with { type: "json" };
import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils/temp";
import tracker from "../eval/touch-hook/_omp_touch.cjs" with { type: "text" };
import compiler from "./aot-compiler.js" with { type: "text" };
import { prepareAotInstall, removeInstallStage } from "./aot-install";
import { COMPILED_EXTERNAL_DEPENDENCIES } from "./binary-dependencies";
import { AOT_BUN_SERIES } from "./build-mode";
import { untilShutdownSignal } from "./shutdown-signal";

const t = defineMessages(copy);

// Bun 1.5 StandaloneModuleGraph: u64 length, graph data, Offsets (32 bytes), trailer.
// Look for the framed graph, not a PE section offset specific to one release or CPU.
const TRAILER = Buffer.from("\n---- Bun! ----\n");
const FOOTER = 32 + TRAILER.length;
const MODULE_SIZE = 52;

interface BytecodeGraph {
	start: number;
	length: number;
	table: number;
	count: number;
	main: number;
	version: string;
}

async function readGraph(file: Bun.BunFile): Promise<BytecodeGraph> {
	const chunkSize = 1024 * 1024;
	for (let end = file.size; end >= FOOTER; end -= chunkSize) {
		const base = Math.max(0, end - chunkSize - FOOTER + 1);
		const chunk = Buffer.from(await file.slice(base, end).arrayBuffer());
		const pos = chunk.lastIndexOf(TRAILER) - 32;
		if (pos < 0) continue;
		const length = Number(chunk.readBigUInt64LE(pos));
		const start = base + pos - length;
		if (start < 8 || length > 0xffffffff) continue;
		const header = Buffer.from(await file.slice(start - 8, start).arrayBuffer());
		if (header.readBigUInt64LE() !== BigInt(length + FOOTER)) continue;
		const table = chunk.readUInt32LE(pos + 8);
		const tableSize = chunk.readUInt32LE(pos + 12);
		const count = tableSize / MODULE_SIZE;
		const main = chunk.readUInt32LE(pos + 16);
		const arg = chunk.readUInt32LE(pos + 20);
		const argSize = chunk.readUInt32LE(pos + 24);
		if (
			!Number.isInteger(count) ||
			main >= count ||
			table + tableSize > length ||
			arg + argSize > length ||
			argSize > 256
		) {
			throw new Error(t("cli.convert-aot.invalid"));
		}
		const userAgent = await file.slice(start + arg, start + arg + argSize).text();
		const version = /^--user-agent=omp\/(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/.exec(userAgent)?.[1];
		const at = start + table + main * MODULE_SIZE;
		const entry = Buffer.from(await file.slice(at, at + MODULE_SIZE).arrayBuffer());
		if (!version || !entry.readUInt32LE(12) || !entry.readUInt32LE(28) || entry[50] !== 1) break;
		return { start, length, table, count, main, version };
	}
	throw new Error(t("cli.convert-aot.expected", { AOT_BUN_SERIES }));
}

/** Install a verified AOT build under the input name, or leave the input untouched when output is given. */
export async function convertAot(input: string, output?: string): Promise<string> {
	const exe = process.platform === "win32" ? "omp-aot.exe" : "omp-aot";
	const { source, destination, backup, publish } = await prepareAotInstall(input, output);
	const graph = await readGraph(Bun.file(source));
	const work = await TempDir.create(path.join(path.dirname(destination), ".omp-aot-"));
	const candidate = work.join(exe);
	const env = { ...Bun.env };
	delete env.BUN_BE_BUN;
	delete env.BUN_OPTIONS;
	delete env.NODE_OPTIONS;
	try {
		await Bun.write(work.join("compile.js"), compiler);
		await Bun.write(work.join("bunfig.toml"), '[install]\nauto = "disable"\n');
		const options = {
			graph,
			tracker,
			external: COMPILED_EXTERNAL_DEPENDENCIES,
			outfile: candidate,
			bunSeries: AOT_BUN_SERIES,
		};
		process.stderr.write(`Compiling omp/${graph.version} for ${process.platform}-${process.arch}...\n`);
		const build = Bun.spawn([source, "--no-install", "--no-env-file", "run", "./compile.js"], {
			cwd: work.path(),
			env: { ...env, BUN_BE_BUN: "1" },
			stdin: Buffer.from(JSON.stringify(options)),
			stdout: "inherit",
			stderr: "inherit",
		});
		await untilShutdownSignal(
			signal => build.kill(signal),
			build.exited.then(code => {
				if (code !== 0) throw new Error(t("cli.convert-aot.compiler", { status: build.signalCode ?? code }));
			}),
		);
		const probe = Bun.spawn([candidate, "--version"], {
			cwd: work.path(),
			env,
			stdin: "ignore",
			stdout: "pipe",
			stderr: "inherit",
			timeout: 15_000,
		});
		const [status, text] = await Promise.all([probe.exited, new Response(probe.stdout).text()]);
		if (status !== 0 || text.trim() !== `omp/${graph.version}`) throw new Error(t("cli.convert-aot.version"));
		await publish(candidate);
		if (backup) process.stderr.write(`Installed AOT at ${destination}; bytecode saved as ${backup}\n`);
	} finally {
		await removeInstallStage(work);
	}
	return destination;
}
