import { statsText } from "../i18n";
import {
	Activity,
	CircleAlert,
	Coins,
	Cpu,
	FolderGit2,
	Frown,
	LayoutGrid,
	type LucideIcon,
	PlugZap,
	ScanSearch,
	Sparkles,
	SquareChartGantt,
	Wrench,
} from "lucide-react";

export type DashboardSection =
	| "overview"
	| "models"
	| "providers"
	| "costs"
	| "requests"
	| "errors"
	| "traces"
	| "tools"
	| "frustration"
	| "projects"
	| "gain"
	| "spotlight";

export interface NavItem {
	id: DashboardSection;
	label: string;
	icon: LucideIcon;
	/** Second key of the `g <key>` jump shortcut. */
	hotkey: string;
}

export interface NavGroup {
	heading: string;
	items: readonly NavItem[];
}

/** Sidebar structure; the order here is the order on screen. */
export const NAV: readonly NavGroup[] = [
	{
		heading: statsText("stats.nav.Usage"),
		items: [
			{ id: "overview", label: statsText("stats.nav.Overview"), icon: LayoutGrid, hotkey: "o" },
			{ id: "models", label: statsText("stats.nav.Models"), icon: Cpu, hotkey: "m" },
			{ id: "providers", label: statsText("stats.nav.Providers"), icon: PlugZap, hotkey: "p" },
			{ id: "costs", label: statsText("stats.nav.Costs"), icon: Coins, hotkey: "c" },
		],
	},
	{
		heading: statsText("stats.nav.Activity"),
		items: [
			{ id: "requests", label: statsText("stats.nav.Requests"), icon: Activity, hotkey: "r" },
			{ id: "errors", label: statsText("stats.nav.Errors"), icon: CircleAlert, hotkey: "e" },
			{ id: "traces", label: statsText("stats.nav.Traces"), icon: SquareChartGantt, hotkey: "t" },
		],
	},
	{
		heading: statsText("stats.nav.Insights"),
		items: [
			{ id: "tools", label: statsText("stats.nav.Tools"), icon: Wrench, hotkey: "l" },
			{ id: "frustration", label: statsText("stats.nav.Frustration"), icon: Frown, hotkey: "f" },
			{ id: "projects", label: statsText("stats.nav.Projects"), icon: FolderGit2, hotkey: "j" },
			{ id: "gain", label: statsText("stats.nav.Gain"), icon: Sparkles, hotkey: "g" },
			{ id: "spotlight", label: "Spotlight", icon: ScanSearch, hotkey: "s" },
		],
	},
];

export const NAV_ITEMS: readonly NavItem[] = NAV.flatMap(group => group.items);

export const SECTIONS: readonly DashboardSection[] = NAV_ITEMS.map(item => item.id);
