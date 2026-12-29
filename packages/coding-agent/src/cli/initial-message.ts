import type { AudioContent, ImageContent } from "@oh-my-pi/pi-ai";
import type { RichTextPart } from "@oh-my-pi/pi-wire";
import type { Args } from "./args";
import type { ProcessedFiles } from "./file-processor";

export function cliInputRichText(
	parts: ProcessedFiles["codex"],
	imageRefs?: readonly number[],
	audioRefs?: readonly number[],
): RichTextPart[] {
	let image = 0;
	let audio = 0;
	return parts.map(part => {
		if (part.type === "image") return { type: "image", n: ++image, ref: imageRefs?.[image - 1] };
		if (part.type === "audio") return { type: "audio", n: ++audio, ref: audioRefs?.[audio - 1] };
		return part.codexMediaError ? `${part.text}\n` : part.text;
	});
}

export interface InitialMessageInput {
	parsed: Args;
	fileText?: string;
	codexFiles?: ProcessedFiles["codex"];
	fileImages?: ImageContent[];
	fileAudios?: AudioContent[];
	stdinContent?: string;
}

export interface InitialMessageResult {
	initialMessage?: string;
	codexInput?: ProcessedFiles["codex"];
	initialImages?: ImageContent[];
	initialAudios?: AudioContent[];
	/** Offset where the first positional message begins; preceding text is attachment or stdin data. */
	commandStart?: number;
}

/** Combine startup prompt sources while retaining where positional text begins. */
export function buildInitialMessage({
	parsed,
	fileText,
	codexFiles,
	fileImages,
	fileAudios,
	stdinContent,
}: InitialMessageInput): InitialMessageResult {
	if (codexFiles && (codexFiles.length || stdinContent !== undefined)) {
		const codexInput: ProcessedFiles["codex"] = [];
		let prefix = "";
		if (stdinContent !== undefined) {
			prefix = codexFiles.length || parsed.messages[0] ? `${stdinContent}\n` : stdinContent;
			codexInput.push({ type: "text", text: stdinContent });
		}
		const initialImages: ImageContent[] = [];
		const initialAudios: AudioContent[] = [];
		for (const part of codexFiles) {
			codexInput.push(part);
			if (part.type === "image") initialImages.push(part);
			else if (part.type === "audio") initialAudios.push(part);
			else prefix += part.codexMediaError ? `${part.text}\n` : part.text;
		}
		return {
			initialMessage: prefix + (parsed.messages.shift() ?? ""),
			commandStart: prefix.length,
			initialImages: initialImages.length ? initialImages : undefined,
			initialAudios: initialAudios.length ? initialAudios : undefined,
			codexInput,
		};
	}
	const hasMedia = (fileImages?.length ?? 0) > 0 || (fileAudios?.length ?? 0) > 0;
	const hasInitialContext = stdinContent !== undefined || fileText !== undefined || hasMedia;
	if (!hasInitialContext) {
		return {
			initialImages: undefined,
			initialAudios: undefined,
		};
	}

	let body = "";
	if (fileText !== undefined) {
		body += fileText;
	}

	const commandText = parsed.messages.shift();
	if (commandText !== undefined) {
		body += commandText;
	}

	const initialMessage =
		stdinContent !== undefined
			? body.length > 0
				? `${stdinContent}\n${body}`
				: stdinContent
			: body.length > 0
				? body
				: hasMedia
					? ""
					: undefined;

	return {
		initialMessage,
		commandStart: (initialMessage?.length ?? 0) - (commandText?.length ?? 0),
		initialImages: fileImages && fileImages.length > 0 ? fileImages : undefined,
		initialAudios: fileAudios && fileAudios.length > 0 ? fileAudios : undefined,
	};
}
