import { browserLocale, browserMessages } from "@oh-my-pi/pi-utils/locale";
import copy from "./stats.messages.json" with { type: "json" };

export const statsLocale = browserLocale() === "zh-Hans" ? "zh-Hans" : "en-US";
export const statsText = browserMessages(copy, statsLocale);
