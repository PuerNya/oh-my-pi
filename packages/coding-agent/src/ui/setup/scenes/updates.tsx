/** @jsxImportSource @oh-my-pi/pi-tui */
/** Updates: install new releases automatically, or only announce them. */
import "../../styles/setup";
import type { SetupScene } from "../types";
import { ChoiceList, ChoiceModel } from "./choice";
import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import messages from "./updates.messages.json" with { type: "json" };

const t = defineMessages(messages);

type UpdateMode = "auto" | "notify";

export const updatesScene: SetupScene = {
	id: "auto-update",
	get title() {
		return t("onboarding.updates.title");
	},
	get subtitle() {
		return t("onboarding.updates.subtitle");
	},
	get step() {
		return t("onboarding.updates.step");
	},
	minVersion: 3,
	mount(context) {
		const model = new ChoiceModel<UpdateMode>({
			context,
			choices: [
				{
					value: "auto",
					label: t("onboarding.updates.auto"),
					detail: t("onboarding.updates.install"),
				},
				{ value: "notify", label: t("onboarding.updates.notify"), detail: t("onboarding.updates.manual") },
			],
			initial: context.host.autoUpdate ? "auto" : "notify",
			commit: mode => context.host.saveAutoUpdate(mode === "auto"),
		});
		return {
			body: (
				<col
					role="omp.setup.updates"
					gap="sm"
					term={() => ({ maxLines: context.maxLines() })}
					onKey={key => model.key(key)}
				>
					<text
						wrap="word"
						spans={[
							{
								s: "muted",
								t: t("onboarding.updates.later"),
							},
						]}
					/>
					<ChoiceList model={model} />
				</col>
			),
			wheel: delta => model.move(delta, false),
		};
	},
};
