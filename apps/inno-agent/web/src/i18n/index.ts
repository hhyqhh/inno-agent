import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import zhCN from "./locales/zh-CN.json";
import en from "./locales/en.json";
import "../types/desktop-bridge.js";

const STORAGE_KEY = "inno.locale";
type SupportedLocale = "zh-CN" | "en";

function getInitialLocale(): SupportedLocale {
	if (typeof window === "undefined") return "zh-CN";
	const saved = window.localStorage.getItem(STORAGE_KEY);
	if (saved === "zh-CN" || saved === "en") return saved;
	return "zh-CN";
}

function syncDocumentLang(lng: SupportedLocale): void {
	if (typeof document !== "undefined") {
		document.documentElement.lang = lng;
	}
}

const initialLocale = getInitialLocale();
syncDocumentLang(initialLocale);

void i18n.use(initReactI18next).init({
	resources: {
		"zh-CN": { translation: zhCN },
		en: { translation: en },
	},
	lng: initialLocale,
	fallbackLng: "zh-CN",
	interpolation: { escapeValue: false },
	returnNull: false,
});

export function setLocale(lng: "zh-CN" | "en"): void {
	void i18n.changeLanguage(lng);
	syncDocumentLang(lng);
	if (typeof window !== "undefined") {
		window.localStorage.setItem(STORAGE_KEY, lng);
		syncDesktopCloseDialogCopy(lng);
	}
}

function syncDesktopCloseDialogCopy(locale: SupportedLocale): void {
	if (typeof window === "undefined") return;
	const resources = locale === "en" ? en : zhCN;
	window.innoDesktop?.setCloseDialogCopy(resources.desktop.closeDialog);
	window.innoDesktop?.setDesktopMenuCopy?.(resources.desktop.menu);
}

	syncDesktopCloseDialogCopy(getInitialLocale());

export default i18n;
