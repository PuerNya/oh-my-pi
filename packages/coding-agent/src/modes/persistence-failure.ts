import { sanitizeText } from "@oh-my-pi/pi-utils";
import { activityText, originalActivityText } from "../i18n/activity";
import { uiText, originalUiText } from "../i18n/interactive-feedback";
import { replaceTabs, truncateToWidth } from "../utils/text-width";
import { shortenPath, TRUNCATE_LENGTHS } from "../utils/render-utils";
import type { SessionContinuation } from "../session/session-listing";
import type { SessionPersistenceNotice } from "../session/session-manager";

/**
 * First-failure notice. The store keeps the unlanded entries in memory and
 * retries the whole transcript on the next write, so this reports a retryable
 * condition and claims nothing about durability — the write may still land.
 * `sanitizeText` leaves tabs and newlines intact, so both are normalized here
 * to keep the result on one line.
 */
export function formatPersistenceFailure(message: string, tui = false): string {
	const detail = truncateToWidth(replaceTabs(sanitizeText(message)).replace(/[\r\n]+/g, " "), TRUNCATE_LENGTHS.LINE);
	return (tui ? activityText : originalActivityText)("activity.store", { detail });
}

/**
 * Teardown-time durability claim, emitted only while the store failure is
 * still latched at dispose: the retry never landed, so the transcript is not
 * durable and the in-memory entries are gone with the process.
 */
export function formatPersistenceDurabilityFailure(message: string, tui = false): string {
	const detail = truncateToWidth(replaceTabs(sanitizeText(message)).replace(/[\r\n]+/g, " "), TRUNCATE_LENGTHS.LINE);
	return (tui ? activityText : originalActivityText)("activity.storeFinal", { detail });
}

/**
 * Write one persistence diagnostic line to stderr and resolve once it is handed off: `process.stderr.write` is
 * fire-and-forget, so a line buffered behind a backpressured pipe would otherwise be lost when the process exits.
 * Rejects when the write itself throws (EPIPE).
 */
export async function writeStderrLineFlushed(line: string): Promise<void> {
	if (process.stderr.write(`${line}\n`)) return;
	const { promise, resolve } = Promise.withResolvers<void>();
	// A closed stream never emits `drain`; resolve on error/close too so an undeliverable line cannot strand the caller.
	const settle = (): void => {
		process.stderr.off("drain", settle);
		process.stderr.off("error", settle);
		process.stderr.off("close", settle);
		resolve();
	};
	process.stderr.on("drain", settle);
	process.stderr.on("error", settle);
	process.stderr.on("close", settle);
	await promise;
}

/**
 * A {@link SessionPersistenceNotice}: saving continues, so this claims no
 * failure. Not truncated, because the notice names the session files the user
 * may need to find.
 */
export function formatPersistenceNotice(notice: SessionPersistenceNotice, tui = false): string {
	const text = tui ? uiText : originalUiText;
	const from = shortenPath(notice.from);
	const to = shortenPath(notice.to);
	let message: string;
	switch (notice.reason) {
		case "open-elsewhere":
			message = text("feedbackUI.persistence.opened", { from, to });
			break;
		case "replaced":
			message = text("feedbackUI.persistence.replaced", { from, to });
			break;
		case "contested":
			message = text("feedbackUI.persistence.contested", { from, to });
			break;
	}
	return replaceTabs(sanitizeText(message)).replace(/[\r\n]+/g, " ");
}

/**
 * Resume of a session file whose conversation went on in another file (see
 * {@link SessionContinuation}). Names both files, so the user sees that the
 * file they asked for was not the one opened.
 */
export function formatSessionContinuationNotice(continuation: SessionContinuation, tui = false): string {
	const text = tui ? uiText : originalUiText;
	const from = shortenPath(continuation.from);
	const to = shortenPath(continuation.session.path);
	// A session moves off its file for every SessionPersistenceNotice reason, not only another process's hold.
	let message: string;
	if (continuation.relation === "earlier") {
		message = text("feedbackUI.persistence.earlier", { from, to });
	} else if (continuation.relation === "other") {
		message = text("feedbackUI.persistence.other", { from, to });
	} else if (continuation.copies > 2) {
		message = text("feedbackUI.persistence.copies", { from, to, count: continuation.copies - 1 });
	} else {
		message = text("feedbackUI.persistence.continued", { from, to });
	}
	return replaceTabs(sanitizeText(message)).replace(/[\r\n]+/g, " ");
}
