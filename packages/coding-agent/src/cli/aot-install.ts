import * as fs from "node:fs";
import * as path from "node:path";
import type { TempDir } from "@oh-my-pi/pi-utils/temp";
import { isEnoent } from "@oh-my-pi/pi-utils/fs-error";
import { errorMessage } from "@oh-my-pi/pi-utils/type-guards";
import { dlopen, FFIType } from "bun:ffi";

/** Whether the file starts like an ELF, PE, or Mach-O executable rather than a script. */
export async function isNativeExecutable(filePath: string): Promise<boolean> {
	const head = Buffer.alloc(4);
	try {
		const file = await fs.promises.open(filePath, "r");
		try {
			if ((await file.read(head, 0, 4, 0)).bytesRead < 4) return false;
		} finally {
			await file.close();
		}
	} catch (error) {
		if (isEnoent(error)) return false;
		throw error;
	}
	if (head.toString("latin1") === "\x7fELF" || head.toString("latin1", 0, 2) === "MZ") return true;
	return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(head.readUInt32BE(0));
}

export function bytecodePath(source: string): string {
	const extension = /\.exe$/i.test(source) ? source.slice(-4) : "";
	const stem = source.slice(0, source.length - extension.length);
	if (stem.toLowerCase().endsWith("-bytecode")) {
		throw new Error("The input already has a -bytecode name. Use --out to keep it and write a separate AOT binary.");
	}
	return `${stem}-bytecode${extension}`;
}

/** Bun's Windows launcher metadata identifies the package entrypoint a generic .exe shim launches. */
export function bunShimMarkerPath(launcherPath: string): string {
	const base = path.basename(launcherPath, path.extname(launcherPath));
	return path.join(path.dirname(launcherPath), `${base}.bunx`);
}

export function assertNoBunShim(launcher: string): void {
	if (process.platform !== "win32") return;
	const marker = bunShimMarkerPath(launcher);
	if (fs.lstatSync(marker, { throwIfNoEntry: false }))
		throw new Error(`Conflicting Bun launcher metadata at ${marker}`);
}

/** Same directory reservation as install.sh and install.ps1. Never steal a possibly live lock. */
export async function withPublicationLock<T>(target: string, publish: () => Promise<T>): Promise<T> {
	const lock = path.join(path.dirname(target), ".omp-install.lock");
	const owner = path.join(lock, crypto.randomUUID());
	for (let attempt = 0; ; attempt++) {
		try {
			await fs.promises.mkdir(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt === 10) {
				throw new Error(`Cannot acquire installation lock at ${lock}: ${errorMessage(error)}`, { cause: error });
			}
			await Bun.sleep(50);
		}
	}
	let marked = false;
	try {
		await fs.promises.mkdir(owner);
		marked = true;
		return await publish();
	} finally {
		try {
			if (marked) await fs.promises.rmdir(owner);
			await fs.promises.rmdir(lock);
		} catch (error) {
			process.stderr.write(`Warning: could not release ${lock}: ${errorMessage(error)}\n`);
		}
	}
}

export async function removeInstallStage(stage: TempDir): Promise<void> {
	try {
		await stage.remove();
	} catch (error) {
		process.stderr.write(`Warning: could not remove ${stage.path()}: ${errorMessage(error)}\n`);
	}
}

export function checkOriginal(file: string, original: fs.BigIntStats): void {
	const now = fs.lstatSync(file, { bigint: true });
	if (
		now.dev !== original.dev ||
		now.ino !== original.ino ||
		now.size !== original.size ||
		now.mtimeNs !== original.mtimeNs
	) {
		throw new Error(`Executable changed during conversion or installation: ${file}`);
	}
}

// Windows allows renaming the running image, but not replacing it. Unlike fs.rename, MoveFileW
// never replaces the destination, including when restoring after a failed second move.
export function moveExclusive(source: string, destination: string): void {
	if (process.platform !== "win32") {
		fs.linkSync(source, destination);
		fs.unlinkSync(source);
		return;
	}
	const kernel = dlopen("kernel32.dll", {
		MoveFileW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
		GetLastError: { args: [], returns: FFIType.u32 },
	});
	const wide = (file: string) => Buffer.from(`${path.toNamespacedPath(file)}\0`, "utf16le");
	try {
		if (!kernel.symbols.MoveFileW(wide(source), wide(destination))) {
			throw new Error(`Cannot rename ${source} to ${destination} (Windows error ${kernel.symbols.GetLastError()})`);
		}
	} finally {
		kernel.close();
	}
}

function swapWindows(source: string, backup: string, candidate: string, original: fs.BigIntStats): void {
	checkOriginal(source, original);
	moveExclusive(source, backup);
	try {
		checkOriginal(backup, original);
		moveExclusive(candidate, source);
	} catch (error) {
		try {
			checkOriginal(backup, original);
			moveExclusive(backup, source);
		} catch (restore) {
			throw new Error(`${errorMessage(error)}; could not restore ${backup}: ${errorMessage(restore)}`, {
				cause: error,
			});
		}
		throw error;
	}
}

function swapPosix(source: string, backup: string, candidate: string, original: fs.BigIntStats): void {
	checkOriginal(source, original);
	// Reserve the backup without clobbering a racing creator. The original name stays live until rename.
	fs.linkSync(source, backup);
	try {
		checkOriginal(source, original);
		fs.renameSync(candidate, source);
	} catch (error) {
		try {
			checkOriginal(source, original);
			checkOriginal(backup, original);
			fs.unlinkSync(backup);
		} catch (cleanup) {
			throw new Error(`${errorMessage(error)}; check backup ${backup}: ${errorMessage(cleanup)}`, { cause: error });
		}
		throw error;
	}
}

/** Replace a checked bytecode file under the caller's lock, retaining the old image at backup. */
export const swapBytecode = process.platform === "win32" ? swapWindows : swapPosix;

/** Capture the input before compiling. Publish only after the staged executable passes its version probe. */
export async function prepareAotInstall(input: string, output?: string) {
	const inPlace = output === undefined;
	if (inPlace && (await fs.promises.lstat(input)).isSymbolicLink()) {
		throw new Error(`Cannot convert a symbolic link in place: ${input}. Specify the real executable or use --out.`);
	}
	const source = await fs.promises.realpath(input);
	const original = await fs.promises.lstat(source, { bigint: true });
	if (!original.isFile()) throw new Error(`Not a regular file: ${source}`);
	const destination = inPlace ? source : path.resolve(output);
	const backup = inPlace ? bytecodePath(source) : undefined;
	const reserved = backup ?? destination;
	try {
		await fs.promises.lstat(reserved);
		throw new Error(
			`${backup ? "Bytecode backup" : "Output"} already exists: ${reserved}. Choose another path with --out.`,
		);
	} catch (error) {
		if (!isEnoent(error)) throw error;
	}
	return {
		source,
		destination,
		backup,
		async publish(candidate: string): Promise<void> {
			await withPublicationLock(destination, async () => {
				assertNoBunShim(destination);
				if (!backup) {
					checkOriginal(source, original);
					return fs.promises.link(candidate, destination);
				}
				swapBytecode(source, backup, candidate, original);
			});
		},
	};
}
