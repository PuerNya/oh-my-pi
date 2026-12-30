/** Side panel entry: theme before first paint, a port to the worker for this window, then the app. */
import "@oh-my-pi/collab-web/src/styles/tokens.css";
import "@oh-my-pi/collab-web/src/styles/base.css";
import "@oh-my-pi/collab-web/src/components/shell/shell.css";
import "@oh-my-pi/collab-web/src/components/transcript/transcript.css";
import "./panel.css";
import { browserLocale } from "@oh-my-pi/pi-utils/locale";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { applyMirroredTheme } from "./storage";
import { WorkerClient } from "./worker-client";

document.documentElement.lang = browserLocale() === "zh-Hans" ? "zh-Hans" : "en-US";
void chrome.storage.local.set({ "omp.language": document.documentElement.lang });
applyMirroredTheme();

const root = document.getElementById("root");
if (root === null) throw new Error("panel.html has no #root");
const { id: windowId } = await chrome.windows.getCurrent();
if (windowId === undefined) throw new Error("The side panel is not attached to a window");
const worker = new WorkerClient(windowId);
window.addEventListener("pagehide", () => worker.close());
createRoot(root).render(<App worker={worker} windowId={windowId} />);
