/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * Composer shape: pick the prompt and status-line layout. The highlighted
 * shape previews below the list (natively the preview is the composer's own
 * rendering, sent as `ansi` at 80 columns).
 */
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import "../../styles/setup";
import { type ComposerShapePreviewLook, previewStatusChrome } from "../../overlays/composer-shape-preview";
import { composerShape } from "../../styles/composer/shapes";
import { composerShapePreviewRows } from "../../styles/overlays/composer-shape-preview";
import type { SetupScene } from "../types";
import { type Choice, ChoiceList, ChoiceModel, keyLabel } from "./choice";
import { actionKeyId } from "../../keys/hints";
import { defineMessages, translate } from "@oh-my-pi/pi-utils/i18n";
import messages from "./composer.messages.json" with { type: "json" };

const t = defineMessages(messages);

/** Shapes in the order the scene lists them. */
const SHAPE_ORDER = ["band", "box", "claude", "pi", "borderless", "rule", "field", "rail"] as const;
const shapeText = {
	band: ["状态栏带（默认）", "弧形输入框上方是两端圆润的通栏状态栏，无外框"],
	box: ["圆角边框", "状态栏嵌入上边框，输入框紧凑显示两行"],
	claude: ["Claude Code", "上下两条通栏横线，状态栏在底部"],
	pi: ["Pi", "横线带边框，状态栏在底部"],
	borderless: ["无边框", "仅显示输入提示符，状态栏在底部，无边框"],
	rule: ["顶部横线", "顶部一条横线，状态信息位于横线上及下方"],
	field: ["紧凑输入框", "单行输入框带底色，两端用强调色标记"],
	rail: ["强调色竖线", "单行输入框带底色，一侧用强调色竖线标记"],
};

/** Columns the native preview is rendered at. */
const NATIVE_PREVIEW_COLS = 80;

export const composerScene: SetupScene = {
	id: "composer-shape",
	get title() {
		return t("onboarding.composer.title");
	},
	get subtitle() {
		return t("onboarding.composer.subtitle");
	},
	get step() {
		return t("onboarding.composer.step");
	},
	minVersion: 2,
	mount(context) {
		const host = context.host;
		const choices: Choice<string>[] = SHAPE_ORDER.map((id, index) => {
			const shape = composerShape(id);
			const [label, detail] = shapeText[id];
			return {
				value: id,
				label: `${index + 1} ${translate(`onboarding.composer.${id}.label`, shape.label ?? id, label)}`,
				detail: translate(`onboarding.composer.${id}.detail`, shape.description ?? "", detail),
			};
		});
		const configured = choices.some(choice => choice.value === host.composerShape) ? host.composerShape : "band";
		const model = new ChoiceModel<string>({
			context,
			choices,
			initial: configured,
			commit: shape => host.saveComposerShape(shape),
		});
		const live = host.composerPreviewStatus;
		const status = live && previewStatusChrome(live, model.selected);
		const intro = t("onboarding.composer.intro", { key: keyLabel(actionKeyId("tui.select.confirm", "enter")) });
		return {
			body: (
				<col
					role="omp.setup.composer"
					gap="sm"
					term={() => ({ maxLines: context.maxLines() })}
					onKey={key => model.key(key)}
				>
					<text spans={[{ s: "muted", t: intro }]} />
					<ChoiceList model={model} />
					<col term={(): ComposerShapePreviewLook => ({ shape: model.selected(), ...(status ? { status } : {}) })}>
						<text spans={[{ s: "muted", t: t("onboarding.composer.preview") }]} />
						<ansi
							cols={NATIVE_PREVIEW_COLS}
							text={() =>
								composerShapePreviewRows(currentTheme(), model.selected(), NATIVE_PREVIEW_COLS).join("\n")
							}
						/>
					</col>
				</col>
			),
			wheel: delta => model.move(delta, false),
		};
	},
};
