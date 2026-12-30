import { browserMessages } from "@oh-my-pi/pi-utils/locale";
import overlay from "../overlay/overlay.messages.json" with { type: "json" };
import panel from "./panel.messages.json" with { type: "json" };

const copy = { ...panel, ...overlay };
export const t = browserMessages(copy);
export const promptText = browserMessages(copy, "en-US");
