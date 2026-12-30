/** @jsxImportSource @oh-my-pi/pi-tui */
import { computed, For, type JSXNode, nativeRendering, type Reactive, read, signal } from "@oh-my-pi/pi-tui";
import { formatDuration } from "@oh-my-pi/pi-utils";
import type { SecretObfuscator } from "../../../secrets/obfuscator";
import { retrySummaryText, switchText } from "../../../session/retry-display";
import type { RetryDetails, RetryErrorEntry, RetryErrorGroup } from "../../../session/retry-state";
import { cardExpansion } from "../expansion";
import { describeFallbackApplied } from "../../../session/retry-fallback-reason";
import { providerDisplayText } from "../provider-text";

const labels = {
	concurrency: "Concurrent request limit",
	quota: "Usage limit reached",
	capacity: "Model at capacity",
	rate: "Rate limit reached",
	timeout: "Connection timed out",
	connection: "Connection interrupted",
	http: "HTTP error",
	unavailable: "Service unavailable",
	other: "Other error",
};
const waits = {
	backoff: "Backoff",
	provider: "Provider requested",
	concurrency: "Wait",
	capacity: "Wait",
	quota: "Wait",
	credentials: "Wait",
	round: "Next round in",
};
const PAGE_SIZE = 10;

function groupTitle(group: RetryErrorGroup): string {
	const status = group.status === undefined ? "" : `${group.status}  `;
	const kind = group.kind === "http" && group.status === 503 ? "unavailable" : group.kind;
	return `${status}${labels[kind]}  ×${group.entries.length}`;
}

function entryTitle(entry: RetryErrorEntry): string {
	const attempt = entry.ordinal === 0 ? "Initial request" : `Retry ${entry.ordinal}`;
	const at = new Date(entry.timestamp).toTimeString().slice(0, 8);
	if (entry.waitMs === undefined) return `${attempt}  ${at}`;
	const wait = (entry.source ? waits[entry.source] : "Wait") + " " + formatDuration(entry.waitMs);
	return `${attempt}  ${at}  ${wait}`;
}

function Pages<T>(props: {
	expanded: () => boolean;
	items: () => readonly T[];
	children: (item: () => T, index: number) => JSXNode;
}): JSXNode {
	const start = signal(0);
	const end = computed(() => (props.expanded() ? props.items().length : 0));
	const page = computed(() => {
		const offset = start();
		const length = Math.max(0, Math.min(PAGE_SIZE, end() - offset));
		return Array.from({ length }, (_, index) => offset + index);
	});
	const button = (direction: "previous" | "next", step: number): JSXNode => (
		<row
			key={direction}
			role="omp.retry.page"
			actions={{ click: direction }}
			onAction={() => start.set(start.peek() + step)}
		>
			<text text={() => (direction === "next" ? "Next page" : "Previous page")} />
		</row>
	);
	return (
		<col role="omp.retry.pages">
			{() => props.expanded() && start() > 0 && button("previous", -PAGE_SIZE)}
			<For each={page}>{index => props.children(() => props.items()[index]!, index)}</For>
			{() => start() + PAGE_SIZE < end() && button("next", PAGE_SIZE)}
		</col>
	);
}

export function RetryDetailsCard(props: {
	details: () => RetryDetails;
	expanded: Reactive<boolean>;
	headline?: () => string;
	obfuscator?: () => SecretObfuscator | undefined;
}): JSXNode {
	const fold = cardExpansion(props.expanded);
	const headline = () => {
		const summary = props.details().summary;
		const label = props.headline?.() ?? retrySummaryText(summary);
		if (!summary.to) return label;
		if (summary.outcome === "fallback")
			return describeFallbackApplied({ from: summary.model, to: summary.to, reason: label });
		return switchText(summary.model, summary.to, true) + "\n" + label;
	};
	return (
		<section
			key="retry-details"
			role="omp.retry.details"
			head={() => [
				{
					t: headline(),
					s: props.headline ? "warning" : props.details().summary.outcome === "failed" ? "error" : "muted",
				},
			]}
			collapsible
			collapsed={() => !fold.expanded()}
			onToggle={fold.toggle}
			onAction={() => fold.toggle(fold.expanded())}
		>
			<Pages expanded={fold.expanded} items={() => props.details().groups}>
				{(group, index) => {
					const open = signal(!nativeRendering() && read(props.expanded));
					return (
						<section
							key={`retry-group-${index}`}
							role="omp.retry.group"
							head={() => [{ t: groupTitle(group()), s: "muted" }]}
							collapsible
							collapsed={() => !open()}
							onToggle={collapsed => open.set(!collapsed)}
							onAction={() => open.set(!open.peek())}
						>
							<Pages expanded={open} items={() => group().entries}>
								{(entry, n) => (
									<col key={`retry-entry-${n}`} role="omp.retry.entry">
										<text spans={() => [{ t: entryTitle(entry()), s: "muted" }]} wrap="word" />
										<text
											spans={() => [
												{ t: providerDisplayText(entry().error, props.obfuscator?.()), s: "mono" },
											]}
											wrap="word"
										/>
									</col>
								)}
							</Pages>
						</section>
					);
				}}
			</Pages>
		</section>
	);
}
