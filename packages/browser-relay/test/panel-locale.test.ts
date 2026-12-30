import { expect, test } from "bun:test";
import { browserMessages } from "@oh-my-pi/pi-utils/locale";
import type { TeachStep } from "../extension/messages";
import overlay from "../extension/overlay/overlay.messages.json" with { type: "json" };
import panel from "../extension/panel/panel.messages.json" with { type: "json" };
import { describeTeachStep, teachPromptText } from "../extension/panel/sheets/teach";

test("Chinese recording labels preserve typed values without translating the generated prompt", () => {
	const step: TeachStep = {
		kind: "type",
		name: "Search",
		value: "{target} 上海",
		title: "Search",
		url: "https://example.com/",
		viewport: { width: 800, height: 600 },
		at: 1,
	};
	const zh = browserMessages({ ...panel, ...overlay }, "zh-Hans");
	expect(describeTeachStep(step, zh)).toBe("已在“Search”中输入“{target} 上海”");
	expect(teachPromptText([step], [])).toContain("1. Typed “{target} 上海” in “Search” — https://example.com/");
});
