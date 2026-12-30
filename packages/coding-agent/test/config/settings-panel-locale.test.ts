import { expect, it } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { createSettingsHost } from "../../src/config/settings-ui";
import { settingsScreen, setupSettingsWindow } from "../helpers/settings-window";

const mount = setupSettingsWindow();

function paletteWindow() {
	const values = new Map<string, unknown>([["appearance.palette", "auto"]]);
	const term = mount(
		{
			context: {
				settings: {
					...createSettingsHost(),
					entries: [
						{
							path: "appearance.palette",
							type: "enum",
							defaultValue: "auto",
							enumValues: ["auto", "off"],
							ui: { tab: "appearance", group: "Theme", label: "配色方案", description: "选择颜色" },
							sourceUi: { tab: "appearance", group: "Theme", label: "Color scheme", description: "Pick colors" },
						},
					],
					get: path => values.get(path),
					set: (path, value) => {
						values.set(path, value);
					},
				},
			},
		},
		{ columns: 56, rows: 20 },
	);
	return { term, values };
}

it.each(["配色方案", "选择颜色", "自动"])(
	"finds the visible %s on a narrow Chinese settings screen and cycles the stored enum",
	query => {
		withLocale("zh-Hans", () => {
			const { term, values } = paletteWindow();
			expect(settingsScreen(term)).toContain("主题");
			term.type(query);
			const screen = settingsScreen(term);
			expect(screen).toContain("配色方案");
			expect(screen).toContain("自动");
			expect(screen).toContain("1 项匹配");
			term.press("enter");
			expect(values.get("appearance.palette")).toBe("off");
		});
	},
);

it.each(["Color scheme", "appearance.palette", "auto", "关"])(
	"does not find a setting by hidden metadata or an unselected option: %s",
	query => {
		withLocale("zh-Hans", () => {
			const { term } = paletteWindow();
			term.type(query);
			expect(settingsScreen(term)).not.toContain("配色方案");
		});
	},
);
