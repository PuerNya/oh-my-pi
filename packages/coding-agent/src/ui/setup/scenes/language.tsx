/** @jsxImportSource @oh-my-pi/pi-tui */
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import "../../styles/setup";
import type { SetupScene } from "../types";
import { ChoiceList, ChoiceModel } from "./choice";
import messages from "./language.messages.json" with { type: "json" };

const t = defineMessages(messages);

export const languageScene: SetupScene = {
	id: "language",
	get title() {
		return t("onboarding.language.title");
	},
	get subtitle() {
		return t("onboarding.language.subtitle");
	},
	get step() {
		return t("onboarding.language.step");
	},
	minVersion: 1,
	mount(context) {
		const model = new ChoiceModel<string>({
			context,
			choices: [
				{ value: "auto", label: t("onboarding.language.auto"), detail: "" },
				{ value: "en-US", label: "2 English", detail: "" },
				{ value: "zh-Hans", label: "3 简体中文", detail: "" },
			],
			initial: context.host.displayLanguage,
			commit: language => context.host.saveDisplayLanguage(language),
		});
		return {
			body: (
				<col
					role="omp.setup.language"
					gap="sm"
					term={() => ({ maxLines: context.maxLines() })}
					onKey={key => model.key(key)}
				>
					<ChoiceList model={model} />
				</col>
			),
			wheel: delta => model.move(delta, false),
		};
	},
};
