import type { AbstractIntlMessages } from "next-intl";
import en from "../../messages/en.json";
import ru from "../../messages/ru.json";
import type { Locale } from "./routing";

export const MESSAGES_BY_LOCALE: Record<Locale, AbstractIntlMessages> = {
	en,
	ru,
};
