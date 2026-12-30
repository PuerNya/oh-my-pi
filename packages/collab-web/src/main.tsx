import "@oh-my-pi/pi-utils/bun/polyfill";
import { browserLocale } from "@oh-my-pi/pi-utils/locale";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import "./styles/tokens.css";
import "./styles/base.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");
document.documentElement.lang = browserLocale() === "zh-Hans" ? "zh-Hans" : "en-US";
createRoot(root).render(<App />);
