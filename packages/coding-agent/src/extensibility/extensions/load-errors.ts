import { replaceTabs, truncateToWidth } from "../../utils/text-width";
import { localizedNotice, originalNotice, renderNotice, type NoticePresentation } from "../../i18n/session-notices";
import type { AgentSession } from "../../session/agent-session";
import { shortenPath, TRUNCATE_LENGTHS } from "../../utils/render-utils";
import type { LoadExtensionsResult, PreparedExtension } from "./types";

type LoadFailure = LoadExtensionsResult["errors"][number];

/** The SDK keeps the loader diagnostic; the TUI needs just the original exception below its own heading. */
const causes = new WeakMap<LoadFailure | PreparedExtension, string | null>();

export function recordExtensionCause<T extends LoadFailure | PreparedExtension>(failure: T, cause: string | null): T {
	causes.set(failure, cause);
	return failure;
}

export function importedExtensionFailure(imported: PreparedExtension, error: string): LoadFailure {
	const failure = { path: imported.path, error };
	const cause = causes.get(imported);
	return cause === undefined ? failure : recordExtensionCause(failure, cause);
}

function diagnostic(error: string): string {
	return truncateToWidth(replaceTabs(error.replace(/\s+/g, " ").trim()), TRUNCATE_LENGTHS.LONG);
}

function extensionLoadNotice(failure: LoadFailure): { message: string; presentation: NoticePresentation } {
	const path = truncateToWidth(replaceTabs(shortenPath(failure.path)), TRUNCATE_LENGTHS.CONTENT);
	const values = { path, error: diagnostic(failure.error) };
	const key = "sessionNotice.extension.load";
	const cause = causes.get(failure);
	const presentation: NoticePresentation =
		cause === null
			? { key: "sessionNotice.extension.factory", values: { path } }
			: { key, values: cause === undefined ? values : { path, error: diagnostic(cause) } };
	return { message: originalNotice(key, values), presentation };
}

export function emitExtensionLoadNotifications(session: Pick<AgentSession, "emitNotice">, errors: LoadFailure[]): void {
	for (const failure of errors) {
		const { message, presentation } = extensionLoadNotice(failure);
		session.emitNotice("warning", message, "extensions", presentation);
	}
}

export function formatExtensionLoadNotifications(errors: LoadFailure[], tui = false): string[] {
	return errors.map(error => {
		const { message, presentation } = extensionLoadNotice(error);
		return tui ? renderNotice(presentation, localizedNotice) : message;
	});
}
