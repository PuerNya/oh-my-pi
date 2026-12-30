import { defineMessages, languageScope, type LanguageScope, withLocale } from "@oh-my-pi/pi-utils/i18n";
import sourceCopy from "./notice-sources.messages.json" with { type: "json" };
import { englishMessages, type MessageValues } from "@oh-my-pi/pi-utils/locale";
import type { AgentSessionEvent } from "../session/agent-session-events";
import copy from "./session-notices.messages.json" with { type: "json" };

type Notice = Extract<AgentSessionEvent, { type: "notice" }>;
export interface NoticePresentation {
	key: keyof typeof copy;
	values?: MessageValues;
	parts?: Readonly<Record<string, readonly NoticePresentation[]>>;
}
export const originalNotice = englishMessages(copy);
export const localizedNotice = defineMessages(copy);
const sourceText = defineMessages(sourceCopy);

/** Keep SDK events and public wires in their original shape. Only the UI worker bridge copies the presentation. */
const presentations = new WeakMap<Notice, NoticePresentation>();

export function noticeEvent(event: Notice, presentation?: NoticePresentation): Notice {
	if (presentation) presentations.set(event, presentation);
	return event;
}

export function toThreadNotice(event: Notice): Notice & { presentation?: NoticePresentation } {
	const presentation = presentations.get(event);
	return presentation ? { ...event, presentation } : event;
}

export function fromThreadNotice(event: Notice & { presentation?: NoticePresentation }): Notice {
	if (!event.presentation) return event;
	const { presentation, ...notice } = event;
	return noticeEvent(notice, presentation);
}

export function renderNotice(presentation: NoticePresentation, text = originalNotice): string {
	const { key, values, parts } = presentation;
	if (!parts) return text(key, values);
	const args: Record<string, string | number> = { ...values };
	for (const name in parts) args[name] = parts[name].map(part => renderNotice(part, text)).join("");
	return text(key, args);
}

export function noticeMessage(event: Notice): string {
	const description = presentations.get(event);
	return description ? renderNotice(description, localizedNotice) : event.message;
}

export function noticeDisplayText(event: Notice): string {
	const message = noticeMessage(event);
	if (!event.source) return message;
	const key = `noticeSource.${event.source}`;
	if (!Object.hasOwn(sourceCopy, key)) return `${event.source}: ${message}`;
	return sourceText("noticeSource.prefix", { source: sourceText(key as keyof typeof sourceCopy), message });
}

export function renderHostNotice(scope: LanguageScope | undefined, description: NoticePresentation): string {
	return scope && scope !== languageScope()
		? withLocale(scope, () => renderNotice(description, localizedNotice))
		: renderNotice(description, localizedNotice);
}

export function localizeNotice(event: Notice, scope: LanguageScope | undefined): Notice {
	const description = presentations.get(event);
	if (!description) return event;
	const message = renderHostNotice(scope, description);
	return message === event.message ? event : noticeEvent({ ...event, message }, description);
}

interface NoticeHost {
	emitNotice(level: Notice["level"], message: string, source?: string, presentation?: NoticePresentation): void;
}

export function emitSessionNotice(
	host: NoticeHost,
	level: Notice["level"],
	presentation: NoticePresentation,
	source?: string,
): string {
	const message = renderNotice(presentation);
	host.emitNotice(level, message, source, presentation);
	return message;
}

export function emitLocalizedNotice(
	host: NoticeHost,
	level: Notice["level"],
	key: NoticePresentation["key"],
	values?: MessageValues,
	source?: string,
): void {
	emitSessionNotice(host, level, { key, values }, source);
}
