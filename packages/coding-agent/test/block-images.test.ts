import { expect, it } from "bun:test";
import { processFileArguments } from "@oh-my-pi/pi-coding-agent/cli/file-processor";
import { TempDir } from "@oh-my-pi/pi-utils";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

it("keeps failed local audio separate from literal file text without exposing its path to Codex", async () => {
	using dir = TempDir.createSync("omp-failed-audio-");
	const audio = dir.join("private.wav");
	const note = dir.join("note.txt");
	await Bun.write(audio, new Uint8Array(0));
	await Bun.write(note, '<file name="literal.wav">');
	const broken = dir.join("private.png");
	await Bun.write(broken, "broken image");
	const result = await processFileArguments([note, audio, broken, note]);
	expect(result.text).toContain(audio);
	const literal = { type: "text" as const, text: `<file name="${note}">\n<file name="literal.wav">\n</file>\n` };
	expect(result.codex).toEqual([
		literal,
		{ type: "text", text: "Codex cannot attach local audio.", codexMediaError: "audio" },
		{ type: "text", text: "Codex cannot attach local image.", codexMediaError: "image" },
		literal,
	]);
	expect(JSON.stringify(result.codex)).not.toContain("private.wav");
});

it("collects image attachments before the provider-layer filter and still reads text files", async () => {
	using dir = TempDir.createSync("omp-block-images-");
	const image = dir.join("image.png");
	const text = dir.join("file.txt");
	await Bun.write(image, Buffer.from(PNG, "base64"));
	await Bun.write(text, "Hello, world!");

	const result = await processFileArguments([image, text]);
	expect(result.images).toEqual([expect.objectContaining({ type: "image" })]);
	expect(result.text).toContain("Hello, world!");
	expect(result.text).toContain(image);
	expect(result.codex).toEqual([
		{ ...result.images[0], codexLocalImage: true },
		{ type: "text", text: `<file name="${text}">\nHello, world!\n</file>\n` },
	]);
	expect(result.images[0]).not.toHaveProperty("codexLocalImage");
});
