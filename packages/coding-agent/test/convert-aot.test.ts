import { describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import { TempDir } from "@oh-my-pi/pi-utils/temp";
import { prepareAotInstall } from "../src/cli/aot-install";
import { convertAot } from "../src/cli/convert-aot-cli";

describe("convert-aot", () => {
	it.each([
		["my.omp.EXE", "my.omp-bytecode.EXE"],
		["omp", "omp-bytecode"],
	])("publishes AOT under %s and preserves the original image as %s", async (name, saved) => {
		await using dir = await TempDir.create();
		const input = dir.join(name);
		const staged = dir.join("staged");
		await Bun.write(input, "bytecode");
		await Bun.write(staged, "native");
		const install = await prepareAotInstall(input);
		await install.publish(staged);
		expect(await Bun.file(input).text()).toBe("native");
		expect(await Bun.file(dir.join(saved)).text()).toBe("bytecode");
	});

	it.skipIf(process.platform !== "win32")("refuses a Bun shim marker created during conversion", async () => {
		await using dir = await TempDir.create();
		const input = dir.join("omp.exe");
		const staged = dir.join("candidate.exe");
		await Bun.write(input, "original");
		const install = await prepareAotInstall(input);
		await Bun.write(staged, "native");
		await Bun.write(dir.join("omp.bunx"), "managed");
		await expect(install.publish(staged)).rejects.toThrow("omp.bunx");
		expect(await Bun.file(input).text()).toBe("original");
		expect(await Bun.file(dir.join("omp.bunx")).text()).toBe("managed");
	});

	it("restores the input name if publishing the candidate fails", async () => {
		await using dir = await TempDir.create();
		const input = dir.join("omp.exe");
		await Bun.write(input, "original");
		const install = await prepareAotInstall(input);
		await expect(install.publish(dir.join("missing"))).rejects.toThrow();
		expect(await Bun.file(input).text()).toBe("original");
		expect(await Bun.file(dir.join("omp-bytecode.exe")).exists()).toBe(false);
	});

	it("does not replace a backup created before or during compilation", async () => {
		await using dir = await TempDir.create();
		const input = dir.join("omp.exe");
		const backup = dir.join("omp-bytecode.exe");
		const staged = dir.join("staged");
		await Bun.write(input, "original");
		const install = await prepareAotInstall(input);
		await Bun.write(staged, "native");
		await Bun.write(backup, "keep");
		await expect(install.publish(staged)).rejects.toThrow();
		await expect(convertAot(input)).rejects.toThrow(/backup already exists/);
		expect(await Bun.file(input).text()).toBe("original");
		expect(await Bun.file(backup).text()).toBe("keep");
	});

	it("does not install over an executable updated during compilation", async () => {
		await using dir = await TempDir.create();
		const input = dir.join("omp.exe");
		const staged = dir.join("staged");
		await Bun.write(input, "original");
		const install = await prepareAotInstall(input);
		await fs.rename(input, dir.join("old"));
		await Bun.write(input, "updated!");
		await Bun.write(staged, "native");
		await expect(install.publish(staged)).rejects.toThrow(/changed during conversion/);
		expect(await Bun.file(input).text()).toBe("updated!");
		expect(await Bun.file(dir.join("omp-bytecode.exe")).exists()).toBe(false);
	});

	it("keeps a retained bytecode launcher usable for separate outputs without stacking backup suffixes", async () => {
		await using dir = await TempDir.create();
		const input = dir.join("omp-bytecode.exe");
		const output = dir.join("custom.exe");
		const staged = dir.join("staged");
		await Bun.write(input, "original");
		await Bun.write(staged, "native");
		await expect(convertAot(input)).rejects.toThrow(/--out/);
		const install = await prepareAotInstall(input, output);
		await install.publish(staged);
		expect(await Bun.file(output).text()).toBe("native");
		expect(await Bun.file(input).text()).toBe("original");
		expect(await Bun.file(dir.join("omp-bytecode-bytecode.exe")).exists()).toBe(false);
	});

	it("preserves both the input and an existing destination, including an alias of the input", async () => {
		await using dir = await TempDir.create();
		const input = dir.join("omp.exe");
		const output = dir.join("omp-aot.exe");
		await Bun.write(input, "original");
		await Bun.write(output, "keep");
		await expect(convertAot(input, input)).rejects.toThrow(/already exists/);
		await expect(convertAot(input, output)).rejects.toThrow(/already exists/);
		expect(await Bun.file(input).text()).toBe("original");
		expect(await Bun.file(output).text()).toBe("keep");
	});

	it("rejects an invalid entry index before executing the input or staging a build", async () => {
		await using dir = await TempDir.create();
		const input = dir.join("damaged");
		const graph = Buffer.alloc(8 + 52 + 48);
		graph.writeBigUInt64LE(100n, 0);
		graph.writeBigUInt64LE(52n, 60);
		graph.writeUInt32LE(52, 72);
		graph.writeUInt32LE(1, 76);
		graph.write("\n---- Bun! ----\n", 92);
		await Bun.write(input, graph);
		await expect(convertAot(input, dir.join("result"))).rejects.toThrow(/Invalid Bun module table/);
		expect(await fs.readdir(dir.path())).toEqual(["damaged"]);
	});
});
