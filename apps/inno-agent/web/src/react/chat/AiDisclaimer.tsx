import { useTranslation } from "react-i18next";
import { cn } from "../ui/cn.js";

/** Subtle disclaimer rendered beneath active conversation and BTW composers. */
export function AiDisclaimer({ className }: { className?: string }) {
	const { t } = useTranslation();
	return (
		<p className={cn("mt-1.5 select-none text-center text-inno-micro leading-4 text-inno-text-subtle", className)}>
			{t("chat.aiDisclaimer", "内容由AI生成，请仔细甄别")}
		</p>
	);
}
