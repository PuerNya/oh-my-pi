import { defineMessages } from "@oh-my-pi/pi-utils/i18n";
import copy from "./interactive-feedback.messages.json" with { type: "json" };

import { englishMessages } from "@oh-my-pi/pi-utils/locale";
export const originalUiText = englishMessages(copy);
export const uiText = defineMessages(copy);
