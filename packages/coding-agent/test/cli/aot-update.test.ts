import { describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { ptree, TempDir } from "@oh-my-pi/pi-utils";
import { prepareAotUpdate } from "../../src/cli/aot-update";

const previous = "19.8.15";
const version = "19.8.16-canary.2";

function report(buildMode: string, release: string, canConvertAot = false): string {
	return JSON.stringify({ name: "omp", buildMode, version: release, canConvertAot });
}

async function fixture(dir: TempDir) {
	const target = dir.join("custom.exe");
	const companion = dir.join("custom-bytecode.exe");
	const bytecode = dir.join("private stage", "new.exe");
	const aot = dir.join("private stage", "compiled.exe");
	await Bun.write(target, "MZ-old-launcher");
	await Bun.write(bytecode, "MZ-new-bytecode");
	const reports = new Map([
		[target, report("aot", previous)],
		[companion, report("bytecode", previous)],
		[bytecode, report("bytecode", version, true)],
		[aot, report("aot", version)],
	]);
	const verbose = new Map<string, string>();
	const exec = async (cmd: string[], opts?: ptree.ExecOptions): Promise<ptree.ExecResult> => {
		const [file, command, flag] = cmd;
		let stdout: string | undefined;
		if (command === "--version") {
			stdout = (flag === "--verbose" ? verbose : reports).get(file);
		} else if (command === "convert-aot") {
			expect(cmd).toEqual([bytecode, "convert-aot", "--out", aot]);
			expect(opts?.cwd).toBe(path.dirname(bytecode));
			await Bun.write(aot, "MZ-new-launcher");
			stdout = aot;
		}
		if (stdout === undefined) throw new Error(`Unexpected command: ${cmd.join(" ")}`);
		return { stdout: `${stdout}\r\n`, stderr: "", exitCode: 0, ok: true };
	};
	return {
		target,
		companion,
		bytecode,
		aot,
		reports,
		verbose,
		exec,
		prepare: () => prepareAotUpdate(target, bytecode, aot, version),
	};
}

describe("prepareAotUpdate", () => {
	it("stages AOT and captures the companion identity without replacing either installed file", async () => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		await Bun.write(f.companion, "MZ-old-bytecode");
		const original = await fs.lstat(f.companion, { bigint: true });
		using _exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		const result = await f.prepare();
		expect(result?.path).toBe(f.companion);
		expect(result?.original?.ino).toBe(original.ino);
		expect(result?.original?.mtimeNs).toBe(original.mtimeNs);
		expect(await Bun.file(f.target).text()).toBe("MZ-old-launcher");
		expect(await Bun.file(f.companion).text()).toBe("MZ-old-bytecode");
		expect(await Bun.file(f.aot).text()).toBe("MZ-new-launcher");
	});

	it("refuses to publish when only the launcher changes during conversion", async () => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		await Bun.write(f.companion, "MZ-old-bytecode");
		using _exec = vi.spyOn(ptree, "exec").mockImplementation(async (cmd, opts) => {
			if (cmd[1] === "convert-aot") {
				await fs.rename(f.target, dir.join("old"));
				await Bun.write(f.target, "MZ-new-launcher");
			}
			return f.exec(cmd, opts);
		});
		await expect(f.prepare()).rejects.toThrow("changed during conversion");
		expect(await Bun.file(f.target).text()).toBe("MZ-new-launcher");
		expect(await Bun.file(f.companion).text()).toBe("MZ-old-bytecode");
	});

	it("preserves legacy AOT without a companion only on an exact verbose version match", async () => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		f.reports.set(f.target, `omp/${previous}`);
		f.verbose.set(f.target, `omp/${version} (AOT)`);
		using _exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		expect(await f.prepare()).toBeUndefined();
		expect(await Bun.file(f.aot).exists()).toBeFalse();
		f.verbose.set(f.target, `omp/${previous} (AOT)`);
		const result = await f.prepare();
		expect(result?.path).toBe(f.companion);
		expect(result?.original).toBeUndefined();
	});

	it("leaves ordinary bytecode installs alone even with a conflicting companion", async () => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		f.reports.set(f.target, report("bytecode", previous, true));
		await fs.mkdir(f.companion);
		using _exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		expect(await f.prepare()).toBeUndefined();
		expect(await Bun.file(f.aot).exists()).toBeFalse();
	});

	it("does not execute or replace a wrapper masquerading as an installed launcher", async () => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		const wrapper = "#!/bin/sh\necho 'omp/19.8.15'\n";
		await Bun.write(f.target, wrapper);
		using exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		await expect(f.prepare()).rejects.toThrow("non-native launcher");
		expect(exec).not.toHaveBeenCalled();
		expect(await Bun.file(f.target).text()).toBe(wrapper);
	});

	it("never runs a script or directory at the companion path", async () => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		using exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		await Bun.write(f.companion, "#!/bin/sh\n");
		await expect(f.prepare()).rejects.toThrow("unrelated");
		await fs.unlink(f.companion);
		await fs.mkdir(f.companion);
		await expect(f.prepare()).rejects.toThrow("unrelated");
		expect(exec.mock.calls.some(([cmd]) => cmd[0] === f.companion)).toBeFalse();
	});

	it.skipIf(process.platform === "win32")("refuses a symlink to another native executable", async () => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		await fs.symlink(f.bytecode, f.companion);
		using exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		await expect(f.prepare()).rejects.toThrow("unrelated");
		expect(exec.mock.calls.some(([cmd]) => cmd[0] === f.companion)).toBeFalse();
	});

	it.each([report("aot", previous), report("bytecode", version)])("refuses an unrelated companion: %s", async info => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		await Bun.write(f.companion, "MZ-other");
		f.reports.set(f.companion, info);
		using _exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		await expect(f.prepare()).rejects.toThrow("unrelated");
		expect(await Bun.file(f.aot).exists()).toBeFalse();
	});

	it.each([report("bytecode", version), report("bytecode", previous, true), report("aot", version, true)])(
		"does not issue convert-aot for an incompatible release: %s",
		async info => {
			using dir = TempDir.createSync("omp-aot-update-");
			const f = await fixture(dir);
			f.reports.set(f.bytecode, info);
			using _exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
			await expect(f.prepare()).rejects.toThrow("convert-aot support");
			expect(await Bun.file(f.aot).exists()).toBeFalse();
		},
	);

	it.each([report("bytecode", version), report("aot", previous)])("rejects wrong AOT output: %s", async info => {
		using dir = TempDir.createSync("omp-aot-update-");
		const f = await fixture(dir);
		f.reports.set(f.aot, info);
		using _exec = vi.spyOn(ptree, "exec").mockImplementation(f.exec);
		await expect(f.prepare()).rejects.toThrow("staged AOT");
		expect(await Bun.file(f.target).text()).toBe("MZ-old-launcher");
	});
});
