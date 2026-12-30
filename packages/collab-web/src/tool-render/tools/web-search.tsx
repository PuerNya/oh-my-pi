import { webText } from "../../locale";
/** `web_search` — provider-backed web search with synthesized answer and sources. */
import type { ReactNode } from "react";
import { Badge, Badges, InvalidArg, Kv, KvGrid, Note, ResultText, Row } from "../parts";
import type { ToolRenderer, ToolRenderProps } from "../types";
import { detailsRecord, isRecord, normalizeWs, num, replaceTabs, resultTextOf, str, truncate } from "../util";

function getDomain(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}

function formatAge(seconds: unknown): string {
	const s = num(seconds);
	if (s === null || s < 0) return "";
	const m = Math.floor(s / 60);
	if (m < 60) return webText("collab.ago.m", { count: m });
	const h = Math.floor(m / 60);
	if (h < 24) return webText("collab.ago.h", { count: h });
	const d = Math.floor(h / 24);
	if (d < 365) return webText("collab.ago.d", { count: d });
	return webText("collab.ago.y", { count: Math.floor(d / 365) });
}

/** Most excerpt lines shown under a source when the provider returned no synthesized answer. */
const EXCERPT_LINES = 3;
/** Longest excerpt line, in characters. */
const EXCERPT_LINE_CHARS = 160;

/**
 * A source's page excerpt as display lines: tabs expanded, whitespace runs
 * collapsed, lines without a letter or digit (blank lines, code fences, rules)
 * dropped, capped at {@link EXCERPT_LINES} lines of {@link EXCERPT_LINE_CHARS}.
 */
function excerptLines(snippet: unknown): string[] {
	const text = str(snippet);
	if (!text) return [];
	const lines: string[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = normalizeWs(replaceTabs(raw));
		if (!/[\p{L}\p{N}]/u.test(line)) continue;
		lines.push(truncate(line, EXCERPT_LINE_CHARS));
		if (lines.length === EXCERPT_LINES) break;
	}
	return lines;
}

function Summary({ args }: ToolRenderProps): ReactNode {
	const query = str(args.query);
	const recency = str(args.recency);
	return (
		<>
			{query === null ? (
				<InvalidArg what="query" />
			) : (
				<span className="tv-pattern">{truncate(normalizeWs(query), 80)}</span>
			)}
			{recency && <Badge>{recency}</Badge>}
		</>
	);
}

function SourceRow({
	source,
	index,
	excerpt,
}: {
	source: Record<string, unknown>;
	index: number;
	/** Show the source's page excerpt under it (no synthesized answer to read instead). */
	excerpt?: boolean;
}): ReactNode {
	const url = str(source.url) ?? "";
	const title = str(source.title)?.trim() || url || webText("collab.card.Untitled");
	const domain = url ? getDomain(url) : "";
	const age = formatAge(source.ageSeconds) || (str(source.publishedDate) ?? "");
	const lines = excerpt ? excerptLines(source.snippet) : [];
	return (
		<Row k={String(index + 1)}>
			{url ? (
				<a href={url} rel="noreferrer" target="_blank">
					{title}
				</a>
			) : (
				title
			)}
			{domain && <span className="tv-faint"> ({domain})</span>}
			{age && <span className="tv-muted"> · {age}</span>}
			{lines.map((line, i) => (
				<span key={i} className="tv-excerpt">
					{line}
				</span>
			))}
		</Row>
	);
}

function Body({ args, result }: ToolRenderProps): ReactNode {
	const query = str(args.query);
	const recency = str(args.recency);
	const limit = num(args.limit);
	const numResults = num(args.num_search_results);

	const details = detailsRecord(result);
	const response = details && isRecord(details.response) ? details.response : null;
	const errorMsg = details ? str(details.error) : null;
	const provider = response ? str(response.provider) : null;
	const model = response ? str(response.model) : null;
	const authMode = response ? str(response.authMode) : null;
	const sources: Record<string, unknown>[] =
		response && Array.isArray(response.sources) ? response.sources.filter(isRecord) : [];
	// Without a synthesized answer the result text is the model-facing numbered listing of these
	// same sources: show each source's excerpt in its row instead of that text.
	const answerless = response !== null && !str(response.answer)?.trim() && sources.length > 0;

	let providerInfo = model && provider ? `${model} @ ${provider}` : (model ?? provider ?? "");
	if (providerInfo && authMode) {
		providerInfo += ` (${authMode === "oauth" ? "OAuth" : authMode === "api_key" ? "API" : authMode})`;
	}

	const usage = response && isRecord(response.usage) ? response.usage : null;
	const usageParts: string[] = [];
	if (usage) {
		const inTok = num(usage.inputTokens);
		const outTok = num(usage.outputTokens);
		const totalTok = num(usage.totalTokens);
		const searchReqs = num(usage.searchRequests);
		if (inTok !== null) usageParts.push(`${webText("collab.card.search.in")} ${inTok}`);
		if (outTok !== null) usageParts.push(`${webText("collab.card.search.out")} ${outTok}`);
		if (totalTok !== null) usageParts.push(`${webText("collab.card.search.total")} ${totalTok}`);
		if (searchReqs !== null) usageParts.push(`${webText("collab.card.search.search")} ${searchReqs}`);
	}

	return (
		<>
			<Badges
				items={[
					recency && `${webText("collab.card.search.recency")}=${recency}`,
					limit !== null && `${webText("collab.card.search.limit")}=${limit}`,
					numResults !== null && `${webText("collab.card.search.results")}=${numResults}`,
					response &&
						webText(sources.length === 1 ? "collab.card.count.source" : "collab.card.count.sources", {
							count: sources.length,
						}),
				]}
			/>
			{(query !== null || providerInfo || usageParts.length > 0) && (
				<KvGrid>
					{query !== null && <Kv k={webText("collab.card.query")}>{query}</Kv>}
					{providerInfo && <Kv k={webText("collab.card.provider")}>{providerInfo}</Kv>}
					{usageParts.length > 0 && <Kv k={webText("collab.card.usage")}>{usageParts.join(" · ")}</Kv>}
				</KvGrid>
			)}
			{errorMsg && !resultTextOf(result) && <Note tone="err">{errorMsg}</Note>}
			{!answerless && <ResultText result={result} maxLines={14} lang="markdown" />}
			{sources.length > 0 && (
				<div className="tv-list">
					{sources.map((source, i) => (
						<SourceRow key={str(source.url) ?? i} source={source} index={i} excerpt={answerless} />
					))}
				</div>
			)}
		</>
	);
}

export const webSearchRenderer: ToolRenderer = { Summary, Body };
