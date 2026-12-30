/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * The standalone model browser: a search field, the model list (keyed
 * `list`, one `item` per model, a `rule` after the Recent block) and the
 * selection's detail (`detail`: name and badges, facts, blurb, then the
 * over-context warning or the current mark and held roles).
 *
 * The host owns the scope ({@link ModelBrowserState.setItems}, roles, MRU,
 * perf) and the callbacks; keys reach the state through the column's
 * `onKey`, native list picks through `select`/`activate` (both pick: a
 * native list highlights on the way), query edits through the field's
 * `edit` events. The terminal look is `omp.model-browser`
 * (`styles/pickers/model-browser`).
 */
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { providerDisplayName } from "@oh-my-pi/pi-catalog/compat/auth";
import { For, type JSXNode } from "@oh-my-pi/pi-tui";
import { joinText } from "@oh-my-pi/pi-tui/text/spans";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { TspSpan, TspText } from "@oh-my-pi/pi-wire";
import {
	formatCostDetail,
	heldRoles,
	isFreeModel,
	type ModelBrowserItem,
	previewPrice,
	type RoleAssignment,
	roleChipLabel,
} from "../../../modes/view-model/overlays/model-browser";
import { thinkingLabel, roleName, speedLabel } from "./model-labels";
import "../../styles/pickers/model-browser";
import type { ModelBrowserTerm } from "../../styles/pickers/model-browser";
import { applyEdit } from "../panels/common";
import {
	flatDescription,
	formatTps,
	formatTtft,
	glyph,
	intelligenceOf,
	isSeparator,
	type ModelBrowserState,
	type RoleChip,
	thinkingGlyph,
	tokenCount,
} from "./model-browser-state";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "./model-browser.messages.json" with { type: "json" };

const t = defineMessages(messages);

/** Detail chips as spans: the current mark, then each held role (auto-selected ones hollow and dim). */
export function roleChipSpans(current: boolean, roles: readonly RoleChip[]): TspSpan[] {
	const spans: TspSpan[] = [];
	if (current)
		spans.push({ s: "success", t: t("ui.model-browser.currentIndicator", { glyph: glyph("status.enabled") }) });
	for (const role of roles) {
		if (spans.length > 0) spans.push({ s: "dim", t: " · " });
		spans.push(
			role.auto
				? { s: "dim", t: `${glyph("status.shadowed")} ${role.label}` }
				: { s: role.color ?? "muted", t: `${glyph("status.enabled")} ${role.label}` },
		);
		const level = thinkingGlyph(role.level);
		if (level) spans.push({ s: "dim", t: ` ${level}` });
	}
	return spans;
}

function itemLabel(browser: ModelBrowserState, item: ModelBrowserItem, showProvider: boolean): TspSpan[] {
	const label: TspSpan[] = [];
	if (showProvider) label.push({ s: "dim", t: `${providerDisplayName(item.provider)}/` });
	label.push(item.labelColor ? { s: item.labelColor, t: item.id } : { t: item.id });
	if (item.selector === browser.currentSelector) label.push({ s: "success", t: ` ${glyph("status.enabled")}` });
	return label;
}

/** One model row of the native list. */
function ModelItem(props: { browser: ModelBrowserState; item: ModelBrowserItem }): JSXNode {
	const { browser, item } = props;
	const row = () => browser.rowView(item);
	const metrics = (): TspSpan[] => {
		const view = row();
		const facts: TspText[] = [
			view.intelligence === undefined ? "" : `${glyph("icon.intelligence")} ${view.intelligence}`,
			view.perf.full,
			view.ctx === undefined ? "" : `${view.ctx} ${glyph("icon.context")}`,
			view.cost,
		];
		return joinText(
			facts.filter(fact => fact.length > 0),
			"  ",
			"dim",
		);
	};
	return (
		<item
			key={item.selector}
			label={() => itemLabel(browser, item, browser.showProvider)}
			value={metrics}
			detail={() => {
				const over = row().overContext;
				return over ? [{ s: "warning", t: `${glyph("status.disabled")} context>${over}` }] : undefined;
			}}
			tone={() => (row().overContext ? "muted" : undefined)}
		/>
	);
}

/** The selection's detail children. */
function detailChildren(browser: ModelBrowserState): JSXNode[] {
	const selected = browser.selected();
	if (!selected) return [];
	const model = selected.model;
	const children: JSXNode[] = [
		<row gap="sm" align="center" wrap>
			<text spans={[{ s: "strong", t: model.name }]} />
			{model.isNew ? <badge text={t("ui.model-browser.new")} tone="accent" /> : null}
			{model.isBeta ? <badge text={t("ui.model-browser.beta")} tone="warning" /> : null}
			{model.isRecommended ? <badge text="recommended" tone="success" /> : null}
		</row>,
		<text
			spans={joinText(browser.detailFacts(selected, { badges: false, description: false }), " · ", "muted")}
			wrap="word"
		/>,
	];
	const description = flatDescription(model.description);
	if (description) children.push(<text spans={[{ s: "dim", t: description }]} wrap="word" lines={2} />);
	if (browser.isOverContext(selected)) {
		const warning = t("ui.model-browser.warning", {
			glyph: glyph("status.disabled"),
			used: tokenCount(browser.contextTokens),
			limit: tokenCount(model.contextWindow ?? 0),
		});
		children.push(<text spans={[{ s: "warning", t: warning }]} wrap="word" />);
	} else {
		const chips = roleChipSpans(selected.selector === browser.currentSelector, browser.roleChips(model));
		if (chips.length > 0) children.push(<text spans={chips} wrap="word" />);
	}
	return children;
}

/** The browser's native tree, drawn in the terminal by the `omp.model-browser` look. */
export function ModelBrowser(props: { browser: ModelBrowserState }): JSXNode {
	const browser = props.browser;
	const term: ModelBrowserTerm = { role: "omp.model-browser", browser };
	return (
		<col gap="sm" term={term} onKey={key => browser.handleKey(key)}>
			<row align="center" gap="sm">
				<text spans={[{ s: "accent", t: glyph("icon.search") }]} />
				<input
					cursor={() => browser.cursor}
					prompt="> "
					sendable={false}
					text={() => browser.query}
					onEdit={edit => {
						const next = applyEdit({ text: browser.query, cursor: browser.cursor }, edit);
						if (next) browser.editQuery(next);
					}}
				/>
			</row>
			<list
				key="list"
				role="omp.model-browser.list"
				selected={() => browser.pickerSelected}
				filter={() => browser.query.trim() || undefined}
				empty={() => {
					if (browser.visible.length > 0) return undefined;
					const text =
						browser.emptyNote?.trim() ||
						(browser.query.trim() ? t("ui.model-browser.none") : t("ui.model-browser.empty"));
					return [{ s: "muted", t: text }];
				}}
				virtual
				grow={1}
				onSelect={id => browser.routePickerItem(id, true)}
				onActivate={id => browser.routePickerItem(id, true)}
			>
				<For each={() => browser.visible}>
					{row => (isSeparator(row) ? <rule key="separator" /> : <ModelItem browser={browser} item={row} />)}
				</For>
			</list>
			<col key="detail" role="omp.model-browser.detail" gap="none">
				{() => detailChildren(browser)}
			</col>
		</col>
	);
}

/** A role badge of the preview: on (accent) when the model holds it, muted when auto-selected, its state as tooltip. */
function roleBadge(browser: ModelBrowserState, role: string, assignment: RoleAssignment | undefined): JSXNode {
	const info = browser.source.getRoleInfo(role);
	const level =
		assignment && assignment.thinkingLevel !== ThinkingLevel.Inherit
			? thinkingLabel(assignment.thinkingLevel)
			: undefined;
	return (
		<badge
			text={roleChipLabel(role, browser.source)}
			tone={assignment ? (assignment.autoSelected ? "muted" : "accent") : undefined}
			title={
				assignment
					? `${roleName(role, info.name)}${assignment.autoSelected ? t("ui.model-browser.auto") : ""}${level ? t("ui.model-browser.level", { level }) : ""}`
					: t("ui.model-browser.unassigned", { name: roleName(role, info.name) })
			}
		/>
	);
}

/**
 * A model's preview (picker sheets' side pane): `full` is the title, the
 * copyable id, badges, a fact grid, every role the model can fill (held
 * ones on) and its description; `compact` one inline fact line and the held
 * roles. `current` marks the session's model.
 */
export function modelPreview(
	browser: ModelBrowserState,
	item: ModelBrowserItem,
	mode: "full" | "compact",
	current: string | undefined,
): JSXNode[] {
	const model = item.model;
	const ctx = model.contextWindow ?? 0;
	const out = model.maxTokens ?? 0;
	const warning = browser.isOverContext(item) ? (
		<text
			spans={[
				{
					s: "warning",
					t: t("ui.model-browser.warningFull", {
						used: tokenCount(browser.contextTokens),
						limit: tokenCount(ctx),
					}),
				},
			]}
			wrap="word"
		/>
	) : null;
	const held = heldRoles(model, browser.roles, browser.source);
	if (mode === "compact") {
		const facts: { k: TspText; v: TspText }[] = [];
		if (ctx > 0) facts.push({ k: t("ui.model-browser.ctx"), v: tokenCount(ctx) });
		if (out > 0) facts.push({ k: t("ui.model-browser.out"), v: tokenCount(out) });
		facts.push({
			k: t("ui.model-browser.price"),
			v: isFreeModel(model) ? t("ui.model-browser.free") : formatCostDetail(model),
		});
		facts.push({
			k: t("ui.model-browser.reasoning"),
			v: model.reasoning ? t("ui.model-browser.yes") : t("ui.model-browser.no"),
		});
		const chips: JSXNode[] = [];
		if (item.selector === current) chips.push(<badge text={t("ui.model-browser.current")} tone="success" />);
		for (const { role, assignment } of held) chips.push(roleBadge(browser, role, assignment));
		return [
			<kv items={facts} layout="inline" />,
			chips.length > 0 ? (
				<row gap="xs" wrap>
					{chips}
				</row>
			) : null,
			warning,
		].filter((node): node is JSXNode => node !== null);
	}
	const badges: JSXNode[] = [];
	if (item.selector === current) badges.push(<badge text={t("ui.model-browser.current")} tone="success" />);
	if (model.isNew) badges.push(<badge text={t("ui.model-browser.new")} tone="accent" />);
	if (model.isBeta) badges.push(<badge text={t("ui.model-browser.beta")} tone="warning" />);
	if (model.isRecommended) badges.push(<badge text={t("ui.model-browser.recommended")} tone="success" />);
	if (model.reasoning) badges.push(<badge text={t("ui.model-browser.reasoning")} />);
	if (model.input.includes("image")) badges.push(<badge text={t("ui.model-browser.vision")} />);
	const measured = browser.measured(item);
	const speed: string[] = [];
	if (measured) {
		speed.push(
			`${formatTps(measured.perf.tps).replace("t/s", " t/s")}${measured.tier ? ` ${speedLabel(measured.tier)}` : ""}`,
		);
		if (measured.perf.ttftMs !== null) speed.push(`${formatTtft(measured.perf.ttftMs).replace("s", " s")} TTFT`);
		speed.push(
			measured.perf.samples === 1
				? t("ui.model-browser.sample", { count: measured.perf.samples })
				: t("ui.model-browser.samples", { count: measured.perf.samples }),
		);
	} else if (model.tps != null && Number.isFinite(model.tps) && model.tps > 0) {
		speed.push(t("ui.model-browser.catalog", { speed: formatTps(model.tps).replace("t/s", " t/s") }));
	}
	const facts: { k: TspText; v: TspText }[] = [];
	const fact = (k: string, v: TspText | undefined): void => {
		if (v) facts.push({ k: [{ s: "muted", t: k }], v: joinText([v], "", "mono") });
	};
	fact(t("ui.model-browser.context"), ctx > 0 ? ctx.toLocaleString("en-US") : undefined);
	const compaction = browser.source.compactionPointFor?.(model);
	if (compaction) {
		const value =
			compaction.tokens === undefined
				? t("ui.model-browser.off")
				: `${compaction.tokens.toLocaleString("en-US")}${compaction.basis !== undefined ? ` · ${compaction.basis}` : ""}`;
		facts.push({
			k: [{ s: "muted", t: t("ui.model-browser.compacts") }],
			v: [
				{ s: "mono", t: value },
				{ s: "dim", t: ` · ${compaction.source}` },
			],
		});
	}
	fact(t("ui.model-browser.max"), out > 0 ? out.toLocaleString("en-US") : undefined);
	fact(t("ui.model-browser.priceFull"), previewPrice(model));
	fact(t("ui.model-browser.speed"), speed.length > 0 ? speed.join(" · ") : undefined);
	fact(
		t("ui.model-browser.intelligence"),
		intelligenceOf(model) === undefined ? undefined : String(intelligenceOf(model)),
	);
	fact(
		t("ui.model-browser.input"),
		model.input
			.map(input =>
				input === "text" ? t("ui.model-browser.text") : input === "image" ? t("ui.model-browser.image") : input,
			)
			.join(" · "),
	);
	fact(t("ui.model-browser.reasoningFull"), model.reasoning ? t("ui.model-browser.yes") : t("ui.model-browser.no"));
	const heldBy = new Map(held.map(entry => [entry.role, entry.assignment]));
	const roles: JSXNode[] = [];
	for (const role of browser.source.knownRoleIds) {
		const info = browser.source.getRoleInfo(role);
		if (info.hidden || !info.accepts(model)) continue;
		roles.push(roleBadge(browser, role, heldBy.get(role)));
	}
	const description = model.description ? sanitizeText(model.description).trim() : "";
	const children: (JSXNode | null)[] = [
		<text role="omp.picker.title" text={model.name} />,
		<text
			spans={[{ s: "mono", t: item.selector }]}
			actions={{ click: "copy" }}
			title={t("ui.model-browser.copyId")}
			truncate="middle"
		/>,
		badges.length > 0 ? (
			<row gap="xs" wrap>
				{badges}
			</row>
		) : null,
		<kv items={facts} />,
		warning,
		roles.length > 0 ? (
			<section head={t("ui.model-browser.roles")}>
				<row gap="xs" wrap>
					{roles}
				</row>
			</section>
		) : null,
		description ? <md text={description} /> : null,
	];
	return children.filter((node): node is JSXNode => node !== null);
}
