import { transcriptEntryMessage } from "../../../../session/transcript/transcript-entry";
import { uiText } from "../../../../i18n/interactive-feedback";
import { bindChoiceLabels } from "../../../../utils/render-utils";
import { jsx } from "@oh-my-pi/pi-tui";
import { CopySelector } from "../../../../ui/overlays/pickers/copy-selector";
import { openPath } from "../../../../utils/open";
import { type CopyPickSource } from "../../../../modes/view-model/overlays/copy-selector";
import type { CustomCommandContext } from "../../../../extensibility/custom-commands/types";
import { isTranscriptEntry } from "../../../../session/session-context";
import type { TextReviewSource } from "./annotation-types";
import { latestAssistantEntry, latestAssistantTextReviewSource } from "./direct-source";

export type AnnotationSourceKind = "code-review" | "last" | "session" | "file" | "prompt" | "draft";

export const ANNOTATION_SOURCE_CHOICES = [
	{
		kind: "code-review",
		get label() {
			return uiText("feedbackUI.annotate.sources.diff.label");
		},
		get description() {
			return uiText("feedbackUI.annotate.sources.diff.description");
		},
	},
	{
		kind: "last",
		get label() {
			return uiText("feedbackUI.annotate.sources.last.label");
		},
		get description() {
			return uiText("feedbackUI.annotate.sources.last.description");
		},
	},
	{
		kind: "session",
		get label() {
			return uiText("feedbackUI.annotate.sources.session.label");
		},
		get description() {
			return uiText("feedbackUI.annotate.sources.session.description");
		},
	},
	{
		kind: "file",
		get label() {
			return uiText("feedbackUI.annotate.sources.file.label");
		},
		get description() {
			return uiText("feedbackUI.annotate.sources.file.description");
		},
	},
	{
		kind: "prompt",
		get label() {
			return uiText("feedbackUI.annotate.sources.prompt.label");
		},
		get description() {
			return uiText("feedbackUI.annotate.sources.prompt.description");
		},
	},
	{
		kind: "draft",
		get label() {
			return uiText("feedbackUI.annotate.sources.draft.label");
		},
		get description() {
			return uiText("feedbackUI.annotate.sources.draft.description");
		},
	},
] as const satisfies ReadonlyArray<{ kind: AnnotationSourceKind; label: string; description: string }>;

export async function selectAnnotationSourceKind(
	ui: Pick<CustomCommandContext["ui"], "select">,
): Promise<AnnotationSourceKind | undefined> {
	const menu = bindChoiceLabels(ANNOTATION_SOURCE_CHOICES);
	return menu.resolve(await ui.select(uiText("feedbackUI.annotate.choose"), menu.labels))?.kind;
}

/** Exact picked content plus the transcript entry/block it came from. */
export interface SessionPick extends CopyPickSource {
	content: string;
	label: string;
}

function sourceKind(selection: SessionPick): TextReviewSource["kind"] {
	if (selection.block?.kind) return selection.block.kind;
	switch (transcriptEntryMessage(selection.entry)?.role) {
		case "toolResult":
			return "code";
		case "bashExecution":
		case "pythonExecution":
			return "command";
		default:
			return "message";
	}
}

function sourceFromSelection(
	ctx: CustomCommandContext,
	selection: SessionPick,
	latestAssistantId: string | undefined,
): TextReviewSource {
	const kind = sourceKind(selection);
	const entryId = selection.entry.id;
	const isLatestWholeAssistant =
		selection.block === undefined &&
		entryId === latestAssistantId &&
		transcriptEntryMessage(selection.entry)?.role === "assistant";
	return {
		id: `${kind}:${entryId}`,
		kind,
		label: selection.label,
		text: selection.content,
		...(selection.block?.language !== undefined && (kind === "code" || kind === "command")
			? { language: selection.block.language }
			: {}),
		provenance: isLatestWholeAssistant ? { kind: "latest-assistant", entryId } : { kind: "session", entryId },
		sessionId: ctx.sessionManager.getSessionId(),
	};
}

/** Choose exact content through the native copy selector without copying it. */
export async function selectSessionTextReviewSource(
	ctx: CustomCommandContext,
	options?: { autoSelect?: "latest-assistant" },
): Promise<TextReviewSource | undefined> {
	const branch = ctx.sessionManager.getBranch();
	if (options?.autoSelect === "latest-assistant") {
		const source = latestAssistantTextReviewSource(branch, ctx.sessionManager.getSessionId());
		if (!source) ctx.ui.notify(uiText("feedbackUI.annotate.empty"), "warning");
		return source;
	}
	const latest = latestAssistantEntry(branch);

	const entries = branch.filter(isTranscriptEntry);
	if (entries.length === 0) {
		ctx.ui.notify(uiText("feedbackUI.annotate.noMessages"), "warning");
		return undefined;
	}
	const selection = await ctx.ui.custom<SessionPick | undefined>(
		(ui, _theme, _keybindings, done) =>
			jsx(CopySelector, {
				entries,
				terminalRows: () => ui.size().rows,
				title: "Select message to annotate",
				actionLabel: "select",
				onPick: (content: string, label: string, source: CopyPickSource) => done({ content, label, ...source }),
				onOpen: (href: string, label: string) => {
					done(undefined);
					openPath(href);
					ctx.ui.notify(uiText("feedbackUI.annotate.opening", { label, href }), "info");
				},
				onCancel: () => done(undefined),
			}),
		{ overlay: true, fullscreen: true },
	);
	return selection ? sourceFromSelection(ctx, selection, latest?.id) : undefined;
}
