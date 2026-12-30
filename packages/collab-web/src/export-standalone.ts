import { browserLocale } from "@oh-my-pi/pi-utils/locale";
import { webText } from "./locale";
/** React tool cards and session traces included by the hosted export viewer generator. */
import "@oh-my-pi/pi-utils/bun/polyfill";
import "./tool-render/standalone";
import "./trace-render/standalone";
import { compactionEntryLabel } from "../../coding-agent/src/session/compaction/transcript-label";
import { portableCompactionSymbols } from "../../coding-agent/src/session/compaction/portable-symbols";

document.documentElement.lang = browserLocale() === "zh-Hans" ? "zh-Hans" : "en-US";

// template.js reads raw entries, including journals in snapshots shared by older clients.
Object.assign(globalThis, {
	ompViewerMessage: webText,
	ompCompactionEntryLabel: (entry: Parameters<typeof compactionEntryLabel>[0]) =>
		compactionEntryLabel(entry, portableCompactionSymbols),
});
