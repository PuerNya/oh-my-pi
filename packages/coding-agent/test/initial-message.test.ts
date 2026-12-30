import { expect, it } from "bun:test";
import type { ImageContent } from "@oh-my-pi/pi-ai";
import { parseArgs } from "@oh-my-pi/pi-coding-agent/cli/args";
import { buildInitialMessage } from "@oh-my-pi/pi-coding-agent/cli/initial-message";
import { submitCliPrompt } from "@oh-my-pi/pi-coding-agent/modes/skill-command";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { useSessionHarness } from "./helpers/agent-session-9";

it("prepends stdin and file content and consumes exactly the first CLI message", () => {
	const parsed = parseArgs(["first", "second"]);
	const images: ImageContent[] = [{ type: "image", data: "abc123", mimeType: "image/png" }];
	const result = buildInitialMessage({ parsed, stdinContent: "stdin", fileText: "file-", fileImages: images });
	expect(result).toMatchObject({ initialMessage: "stdin\nfile-first", initialImages: images });
	expect(parsed.messages).toEqual(["second"]);
});

it("consumes no arguments when there is no file or stdin input", () => {
	const parsed = parseArgs(["first", "second"]);
	const { initialMessage, initialImages } = buildInitialMessage({ parsed });
	expect(initialMessage).toBeUndefined();
	expect(initialImages).toBeUndefined();
	expect(parsed.messages).toEqual(["first", "second"]);
});

const harness = useSessionHarness({ openai: "test-key" });
const model = buildModel({
	api: "codex-compatible-responses",
	id: "gpt-6.3-astra",
	provider: "openai",
	name: "Astra",
	baseUrl: "http://127.0.0.1/v1",
	reasoning: true,
	input: ["text", "image", "audio"],
	contextWindow: 128000,
	maxTokens: 16384,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

it.each([false, true])("uses ordered SDK image blocks even with conflicting images: %s", async conflicting => {
	const { session, mock } = harness.create({ model, settings: { "images.noAutoResize": true } });
	const image: ImageContent = {
		type: "image",
		mimeType: "image/png",
		data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
		codexLocalImage: true,
	};
	const text = { type: "text" as const, text: "between" };
	await session.prompt("describe", {
		codexInput: [image, text, image],
		images: conflicting ? [{ ...image, codexLocalImage: undefined }] : undefined,
	});
	const user = mock.calls[0].context.messages.find(message => message.role === "user");
	const orderedImage = expect.objectContaining({ type: "image", codexLocalImage: true });
	expect(user?.content).toEqual([orderedImage, text, orderedImage, { type: "text", text: "describe" }]);
});

for (const positional of ["review this", "/skill:review review this"]) {
	it(`keeps CLI attachments and errors in one user turn before ${positional}`, async () => {
		const { session, mock } = harness.create({ model, settings: { "images.noAutoResize": true } });
		const filePath = harness.dir.join("review", "SKILL.md");
		await Bun.write(filePath, "---\nname: review\ndescription: review\n---\nREVIEW BODY\n");
		const skill = {
			name: "review",
			description: "review",
			filePath,
			baseDir: harness.dir.join("review"),
			source: "test",
		};
		const parsed = parseArgs([positional, "next"]);
		const stdinContent = "/skill:review from stdin";
		const literal = { type: "text" as const, text: "<file>Codex cannot attach local audio.</file>\n" };
		const failure = {
			type: "text" as const,
			text: "Codex cannot attach local audio.",
			codexMediaError: "audio" as const,
		};
		const image: ImageContent = {
			type: "image",
			mimeType: "image/png",
			data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
			codexLocalImage: true,
		};
		const audio = { type: "audio" as const, mimeType: "audio/wav", data: "AAAA", codexLocalAudio: true as const };
		const initial = buildInitialMessage({
			parsed,
			stdinContent,
			codexFiles: [audio, literal, image, failure],
		});
		await submitCliPrompt({ session, skillCommands: new Map([["skill:review", skill]]) }, initial.initialMessage!, {
			commandStart: initial.commandStart,
			images: initial.initialImages,
			audios: initial.initialAudios,
			codexInput: initial.codexInput,
		});
		expect(parsed.messages).toEqual(["next"]);
		const messages = mock.calls[0].context.messages;
		expect(messages.filter(message => message.role === "user").map(message => message.content)).toEqual([
			[
				{ type: "text", text: stdinContent },
				audio,
				literal,
				expect.objectContaining({ type: "image", codexLocalImage: true, data: expect.any(String) }),
				failure,
				{ type: "text", text: expect.stringContaining("review this") },
			],
		]);
		expect(JSON.stringify(messages).includes("REVIEW BODY")).toBe(positional.startsWith("/skill:"));
		const user = messages.find(message => message.role === "user");
		if (positional.startsWith("/skill:")) expect(user).toMatchObject({ codexFilePrefixLength: 5 });
		else expect(user).not.toHaveProperty("codexFilePrefixLength");
		expect(JSON.stringify(messages.filter(message => message.role === "developer"))).not.toContain(failure.text);
	});
}
