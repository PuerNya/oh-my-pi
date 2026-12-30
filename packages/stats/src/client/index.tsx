import { statsLocale, statsText } from "./i18n";
import "./styles.css";
import { createRoot } from "react-dom/client";
import App from "./App";

document.documentElement.lang = statsLocale;
document.title = "omp / " + statsText("stats.Shell.Stats");
const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(<App />);
