import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { englishMessages } from "@oh-my-pi/pi-utils/locale";
import copy from "./session-feedback.messages.json" with { type: "json" };

export const sessionText = defineMessages(copy);
export const originalSessionText = englishMessages(copy);
