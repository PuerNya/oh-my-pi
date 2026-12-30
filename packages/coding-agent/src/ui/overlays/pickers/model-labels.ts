import { translate } from "@oh-my-pi/pi-utils/i18n";
import { getConfiguredThinkingLevelMetadata } from "../../../thinking/levels";
import type { ConfiguredThinkingLevel } from "../../../utils/render-utils";
import { MODEL_PICKER_COLUMNS } from "../../../modes/view-model/overlays/model-browser";

const levels: Readonly<Record<ConfiguredThinkingLevel, readonly [string, string]>> = {
	inherit: ["继承", "继承会话默认设置"],
	off: ["关闭", "不进行推理"],
	minimal: ["最低", "极简推理（约 1k 个 token）"],
	low: ["低", "轻度推理（约 2k 个 token）"],
	medium: ["中", "中等推理（约 8k 个 token）"],
	high: ["高", "深度推理（约 16k 个 token）"],
	xhigh: ["极高", "扩展推理（约 32k 个 token）"],
	max: ["最高", "使用模型支持的最高推理级别"],
	ultra: ["主动委派", "主动将工作委派给多个智能体"],
	persistent: ["持续工作", "为长时间运行的任务持续推理"],
	auto: ["自动", "根据每次输入自动判断"],
};
export function thinkingLabel(
	level: ConfiguredThinkingLevel,
	english = getConfiguredThinkingLevelMetadata(level).label,
): string {
	return translate(
		`ui.model.level.${level}.${english === english.toLowerCase() ? "label" : "step"}`,
		english,
		levels[level][0],
	);
}
export function thinkingDescription(level: ConfiguredThinkingLevel): string {
	return translate(
		`ui.model.level.${level}.description`,
		getConfiguredThinkingLevelMetadata(level).description,
		levels[level][1],
	);
}
const roles = new Map<string, readonly [string, string]>([
	["default", ["Default", "默认"]],
	["smol", ["Fast", "高速"]],
	["slow", ["Thinking", "推理"]],
	["vision", ["Vision", "视觉"]],
	["plan", ["Architect", "架构设计"]],
	["commit", ["Commit", "提交"]],
	["tiny", ["Tiny", "微型"]],
	["memory", ["Memory", "记忆"]],
	["task", ["Subtask", "子任务"]],
	["advisor", ["Advisor", "顾问"]],
	["widget", ["Job widgets", "任务组件"]],
	["image", ["Image generation", "图片生成"]],
	["web", ["Web search", "网页搜索"]],
	["speech", ["Speech", "语音"]],
	["dictation", ["Dictation", "听写"]],
	["judge", ["Judge", "评判"]],
]);
export function roleName(role: string, english: string): string {
	const builtin = roles.get(role);
	return builtin && builtin[0] === english ? translate(`ui.model.role.${role}`, english, builtin[1]) : english;
}
export function speedLabel(tier: string): string {
	switch (tier) {
		case "priority":
		case "fast":
			return translate(`ui.model.speed.${tier}`, tier, "高速");
		case "ultrafast":
			return translate("ui.model.speed.ultrafast", tier, "超高速");
		case "slow":
		case "flex":
			return translate(`ui.model.speed.${tier}`, tier, "低速");
		case "std":
		case "default":
			return translate(`ui.model.speed.${tier}`, tier, "标准");
		default:
			return tier;
	}
}
export function modelColumns() {
	return MODEL_PICKER_COLUMNS.map(column =>
		column.id === "int"
			? { ...column, head: translate("ui.model.columns.int", "Int", "智能") }
			: column.id === "ctx"
				? { ...column, head: translate("ui.model.columns.ctx", "Ctx", "上下文") }
				: column,
	);
}
