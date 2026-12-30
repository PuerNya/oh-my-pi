import { isRecord, parseFrontmatter } from "@oh-my-pi/pi-utils";
import { uiLocale } from "@oh-my-pi/pi-utils/i18n";
import type { SlashCommand } from "../../capability/slash-command";
import { sanitizeDisplayField, sanitizeDisplayLineField, sanitizeDisplayText } from "./display-text";

export interface LiveToolRecord {
	name: string;
	label?: string;
	description?: string;
	parameters?: unknown;
	hidden?: boolean;
	loadMode?: "essential" | "discoverable";
	/** Origin class from session `ToolInfo.sourceInfo.source`. */
	source?: "builtin" | "mcp" | "sdk" | "extension";
	/** Originating module path when the session actually has one. */
	sourcePath?: string;
}

export interface CommandPreview {
	description?: string;
	body: string;
	argumentHint?: string;
	usesArguments: boolean;
}

/** First JSDoc on a custom-tool file, minus symlink footnotes. */
export function parseToolFileHeader(source: string): string | undefined {
	const match = source.match(/^\s*\/\*\*([\s\S]*?)\*\//);
	if (!match) return undefined;
	const body = match[1]
		.split("\n")
		.map(line => line.replace(/^\s*\*\s?/, "").trimEnd())
		.join("\n")
		.trim();
	const paragraphs = body
		.split(/\n\s*\n/)
		.map(paragraph => paragraph.trim())
		.filter(paragraph => paragraph.length > 0 && !/^symlink:/i.test(paragraph));
	return paragraphs.length > 0 ? sanitizeDisplayField(paragraphs.join("\n\n")) : undefined;
}

export interface ExtensionInspectorSource {
	readToolHeader?(filePath: string): string | undefined;
	/** Optional application parser for raw frontmatter; otherwise fields must already be normalized. */
	parseRule?(raw: Record<string, unknown>): {
		condition?: string[];
		astCondition?: string[];
		scope?: string[];
		agents?: string[];
	};
}

function optionalTrimmedString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function descriptionTranslations(value: unknown): SlashCommand["descriptionTranslations"] {
	if (!isRecord(value)) return undefined;
	const translations: Record<string, string> = Object.create(null);
	for (const [locale, text] of Object.entries(value)) {
		const description = typeof text === "string" ? sanitizeDisplayLineField(text) : undefined;
		if (description) translations[locale] = description;
	}
	return translations;
}

/** Retain the locale map: discovery can outlive the current interface language. */
export function slashCommandFrontmatterDisplay(
	frontmatter: Record<string, unknown>,
): Pick<SlashCommand, "description" | "descriptionTranslations" | "argumentHint"> {
	const translations = descriptionTranslations(
		frontmatter.descriptionTranslations ?? frontmatter["description-translations"],
	);
	return {
		description: optionalTrimmedString(frontmatter.description),
		...(translations && { descriptionTranslations: translations }),
		argumentHint: optionalTrimmedString(
			frontmatter.argumentHint ?? ("argument-hint" in frontmatter ? frontmatter["argument-hint"] : undefined),
		),
	};
}

export function commandPreview(
	content: string | undefined,
	preserved?: { description?: unknown; descriptionTranslations?: unknown },
): CommandPreview {
	const { frontmatter, body } = parseFrontmatter(content ?? "", { source: "slash-command", rawKeys: true });
	const display = slashCommandFrontmatterDisplay(frontmatter);
	const translations = descriptionTranslations(preserved?.descriptionTranslations) ?? display.descriptionTranslations;
	return {
		description:
			translations?.[uiLocale()] ??
			sanitizeDisplayField(optionalTrimmedString(preserved?.description) ?? display.description),
		body: sanitizeDisplayText(body),
		argumentHint: sanitizeDisplayField(display.argumentHint),
		usesArguments: /\$ARGUMENTS\b/.test(body),
	};
}
