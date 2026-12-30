import { expect, test } from "bun:test";
import { withLocale } from "@oh-my-pi/pi-utils/i18n";
import { isNewTip, tipText, welcomeTip } from "../src/ui/welcome/tips";

test("translated welcome tips keep the Tern link off Tern itself", () => {
	withLocale("zh-Hans", () => {
		const roll = { nagRoll: 1, tipRoll: 0.99999, preset: "ascii" };
		const tip = welcomeTip({ ...roll, tern: false })!;
		expect(tip).toContain("悄悄告诉你");
		expect(tip).not.toContain("[NO-TERN]");
		expect(tipText(tip, { preset: "ascii", platform: "linux" })).toContainEqual({
			t: "tern",
			s: "link",
			href: "https://scl.so/tern",
		});
		const nativeTip = welcomeTip({ ...roll, tern: true })!;
		expect(nativeTip).not.toContain("https://scl.so/tern");
		expect(nativeTip).toContain("{key:escape}");
	});
});

test("the new-tip marker is separate from the localized shortcut text", () => {
	const tip = "按 {action:app.test} 继续 [NEW]";
	expect(isNewTip(tip)).toBe(true);
	expect(tipText(tip, { preset: "ascii", platform: "linux", action: () => "F3" })).toBe("按 F3 继续");
});
