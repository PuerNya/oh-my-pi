import * as fs from "node:fs";
import * as path from "node:path";
import { withFileLockSync } from "@oh-my-pi/pi-utils/file-lock";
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

function checkOriginal(file: string, original: fs.BigIntStats): void {
	const now = fs.lstatSync(file, { bigint: true });
	if (
		now.dev !== original.dev ||
		now.ino !== original.ino ||
		now.size !== original.size ||
		now.mtimeNs !== original.mtimeNs
	) {
		throw new Error(`Bytecode executable changed during conversion: ${file}`);
	}
}

// Windows allows renaming the running image, but not replacing it. Unlike fs.rename, MoveFileW
// never replaces the destination, including when restoring after a failed second move.
function swapWindows(source: string, backup: string, candidate: string, original: fs.BigIntStats): void {
	const kernel = dlopen("kernel32.dll", {
		MoveFileW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
		GetLastError: { args: [], returns: FFIType.u32 },
	});
	const wide = (file: string) => Buffer.from(`${path.toNamespacedPath(file)}\0`, "utf16le");
	const move = (from: string, to: string) => {
		if (!kernel.symbols.MoveFileW(wide(from), wide(to))) {
			throw new Error(`Cannot rename ${from} to ${to} (Windows error ${kernel.symbols.GetLastError()})`);
		}
	};
	try {
		checkOriginal(source, original);
		move(source, backup);
		try {
			move(candidate, source);
		} catch (error) {
			try {
				checkOriginal(backup, original);
				move(backup, source);
			} catch (restore) {
				throw new Error(`${errorMessage(error)}; could not restore ${backup}: ${errorMessage(restore)}`, {
					cause: error,
				});
			}
			throw error;
		}
	} finally {
		kernel.close();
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
			if (!backup) return fs.promises.link(candidate, destination);
			// Share omp update's target lock. No await between moving the live image and restoring its name.
			withFileLockSync(source, () => {
				swapBytecode(source, backup, candidate, original);
			});
		},
	};
}
