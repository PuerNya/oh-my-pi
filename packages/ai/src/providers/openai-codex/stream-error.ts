import { type } from "@oh-my-pi/omptype";
import * as AIError from "../../error";
import { getHeadersFromError, getRetryAfterMsFromHeaders, type HeadersLike } from "../../utils/retry-after";
import { CODEX_RETRYABLE_EVENT_CODES } from "../openai-codex-transport";

const CODEX_RETRYABLE_EVENT_MESSAGE =
	/processing your request|retry your request|temporar(?:y|ily)|overloaded|service.?unavailable|internal error|server error/i;

export class CodexProviderStreamError extends Error {
	readonly retryable: boolean;
	/** The most specific failure identifier: the error's `code`, else its `type`. */
	readonly code?: string;
	/** The error's category (`invalid_request_error`), kept apart from its specific `code`. */
	readonly errorType?: string;
	/** The request field the error names (`input[3].tools[0]`). */
	readonly param?: string;
	readonly headers?: HeadersLike;

	constructor(
		message: string,
		retryable: boolean,
		code?: string,
		headers?: HeadersLike,
		detail?: { errorType?: string; param?: string },
	) {
		super(message);
		this.name = "CodexProviderStreamError";
		this.retryable = retryable;
		this.code = code;
		this.errorType = detail?.errorType;
		this.param = detail?.param;
		this.headers = headers;
	}
}

const optionalCodexString = type("unknown").pipe(raw => {
	const out = type("string")(raw);
	return out instanceof type.errors ? undefined : out;
});

const innerErrorDetailSchema = type({
	"code?": optionalCodexString,
	"type?": optionalCodexString,
	"message?": optionalCodexString,
	"param?": optionalCodexString,
	"resets_at?": "unknown",
});

const codexErrorDetailSchema = type("unknown").pipe(raw => {
	const out = innerErrorDetailSchema(raw);
	return out instanceof type.errors ? undefined : out;
});

const innerFailureEventSchema = type({
	"type?": optionalCodexString,
	"code?": optionalCodexString,
	"message?": optionalCodexString,
	"status?": optionalCodexString,
	"error?": codexErrorDetailSchema,
	"response?": type("unknown").pipe(raw => {
		const out = type({
			"error?": codexErrorDetailSchema,
			"message?": optionalCodexString,
			"status?": optionalCodexString,
		})(raw);
		return out instanceof type.errors ? undefined : out;
	}),
});

/** Both transports accept the same nested response.failed and flat error events. */
function parseFailure(raw: Record<string, unknown>) {
	const event = innerFailureEventSchema(raw);
	if (event instanceof type.errors) return undefined;
	const error = event.error ?? event.response?.error;
	return {
		event,
		error,
		code: error?.code ?? error?.type ?? event.code,
		message: error?.message ?? event.message ?? event.response?.message,
	};
}

function isRetryable(code?: string, message?: string): boolean {
	if (code && CODEX_RETRYABLE_EVENT_CODES.has(code.toLowerCase())) return true;
	return (
		!!message &&
		(CODEX_RETRYABLE_EVENT_MESSAGE.test(message) ||
			AIError.PYTHON_HTTP2_STREAM_RESET_PATTERN.test(message) ||
			AIError.PYTHON_HTTP_INCOMPLETE_CHUNK_PATTERN.test(message))
	);
}

export function isRetryableCodexFailureEvent(rawEvent: Record<string, unknown>): boolean {
	const failure = parseFailure(rawEvent);
	return failure !== undefined && isRetryable(failure.code, failure.message);
}

export function createCodexProviderStreamError(rawEvent: Record<string, unknown>): CodexProviderStreamError {
	const failure = parseFailure(rawEvent);
	if (!failure) return new CodexProviderStreamError("Codex response failed", false);
	const { event, error: nestedError, code, message } = failure;
	const prefix = event.type === "error" ? "Codex error event" : "Codex response failed";
	let formattedMessage = formatCodexFailure(rawEvent, prefix, code, message, event.response?.status ?? event.status);
	const resetsAt = nestedError?.resets_at;
	if (code === "usage_limit_reached" && typeof resetsAt === "number" && resetsAt * 1000 > Date.now()) {
		// Recovery compares all retry-after values, even when the message already names a reset.
		// Keep the absolute deadline so stream cleanup doesn't extend the wait.
		const deadline = new Date(resetsAt * 1000).toJSON();
		if (deadline) formattedMessage += ` retry-after=${deadline}`;
	}
	// The nested error's headers are the specific source; the event's own apply when they carry no retry hint.
	const nestedHeaders = getHeadersFromError(nestedError);
	const headers =
		getRetryAfterMsFromHeaders(nestedHeaders) === undefined ? getHeadersFromError(rawEvent) : nestedHeaders;
	return new CodexProviderStreamError(formattedMessage, isRetryable(code, message), code || undefined, headers, {
		errorType: nestedError?.type,
		param: nestedError?.param,
	});
}

function formatCodexFailure(
	rawEvent: Record<string, unknown>,
	prefix: string,
	code?: string,
	message?: string,
	status?: string,
): string {
	const meta: string[] = [];
	if (code) meta.push(`code=${code}`);
	if (status) meta.push(`status=${status}`);

	if (message) {
		const metaText = meta.length ? ` (${meta.join(", ")})` : "";
		return `${prefix}: ${message}${metaText}`;
	}
	if (meta.length) {
		return `${prefix} (${meta.join(", ")})`;
	}
	try {
		const rawEventJson = JSON.stringify(rawEvent);
		const truncatedRawEventJson =
			rawEventJson.length <= 800
				? rawEventJson
				: `${rawEventJson.slice(0, 800)}…[truncated ${rawEventJson.length - 800}]`;
		return `${prefix}: ${truncatedRawEventJson}`;
	} catch {
		return prefix;
	}
}
