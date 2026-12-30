import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import { englishMessages } from "@oh-my-pi/pi-utils/locale";
import copy from "./activity.messages.json" with { type: "json" };

export const activityText = defineMessages(copy);
export const originalActivityText = englishMessages(copy);
