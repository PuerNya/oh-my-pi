import * as fs from "node:fs";
import * as path from "node:path";
import { isEnoent, isRecord, ptree } from "@oh-my-pi/pi-utils";
import { bytecodePath as companionPath, isNativeExecutable } from "./aot-install";
import { isBuildVersion } from "./build-service";

interface BuildInfo {
	version: string;
	buildMode: "bytecode" | "aot";
	canConvertAot: boolean;
}

async function inspectFile(file: string): Promise<fs.BigIntStats | undefined> {
	try {
		return await fs.promises.lstat(file, { bigint: true });
	} catch (error) {
		if (isEnoent(error)) return undefined;
		throw error;
	}
}

async function probe(file: string, cwd: string, original?: fs.BigIntStats): Promise<BuildInfo | undefined> {
	const stat = original ?? (await inspectFile(file));
	if (!stat?.isFile() || !(await isNativeExecutable(file))) return undefined;
	const report = async (flag: string) => {
		const result = await ptree.exec([file, "--version", flag], { cwd, timeout: 10_000 });
		return result.stdout.trim();
	};
	const text = await report("--json");
	if (text.startsWith("omp/")) {
		const version = text.slice(4);
		if (!isBuildVersion(version)) return undefined;
		const verbose = await report("--verbose");
		if (verbose === `${text} (AOT)`) return { version, buildMode: "aot", canConvertAot: false };
		if (verbose === `${text} (Bytecode)`) return { version, buildMode: "bytecode", canConvertAot: false };
		return undefined;
	}
	if (/[\r\n]/.test(text) || !text.startsWith("{")) return undefined;
	const info: unknown = JSON.parse(text);
	if (!isRecord(info) || info.name !== "omp") return undefined;
	const { version, buildMode, canConvertAot } = info;
	if (typeof version !== "string" || !isBuildVersion(version)) return undefined;
	if (buildMode !== "bytecode" && buildMode !== "aot") return undefined;
	return { version, buildMode, canConvertAot: canConvertAot === true };
}

/**
 * Under the target lock, stage AOT from verified release bytecode only for an installed AOT launcher.
 * Returns the companion destination and its pre-conversion identity, or undefined for other installs.
 * The caller owns publication, rechecking that identity, and cleanup of both staged files.
 */
export async function prepareAotUpdate(
	targetPath: string,
	bytecodePath: string,
	aotPath: string,
	version: string,
): Promise<{ path: string; original?: fs.BigIntStats } | undefined> {
	const cwd = path.dirname(bytecodePath);
	// The launcher on disk may have changed since this updater started.
	const installed = await probe(targetPath, cwd);
	if (installed?.buildMode !== "aot") return undefined;

	const destination = companionPath(targetPath);
	const original = await inspectFile(destination);
	if (original) {
		const companion = await probe(destination, cwd, original);
		if (companion?.buildMode !== "bytecode" || companion.version !== installed.version) {
			throw new Error(`Refusing to replace unrelated bytecode companion: ${destination}`);
		}
	}

	// Older releases may interpret an unknown subcommand as a prompt.
	const release = await probe(bytecodePath, cwd);
	if (release?.buildMode !== "bytecode" || release.version !== version || !release.canConvertAot) {
		throw new Error(`Expected omp ${version} bytecode with convert-aot support`);
	}
	await ptree.exec([bytecodePath, "convert-aot", "--out", aotPath], { cwd, timeout: 300_000 });
	const staged = await probe(aotPath, cwd);
	if (staged?.buildMode !== "aot" || staged.version !== version) {
		throw new Error(`Expected staged AOT executable for omp ${version}`);
	}
	return { path: destination, original };
}
