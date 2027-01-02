import { useTranslation } from "react-i18next";
import { cn } from "../ui/cn.js";

/** Subtle disclaimer rendered beneath active conversation and BTW composers. */
export function AiDisclaimer({ className }: { className?: string }) {
	const { t } = useTranslation();
	return (
		<p
			className={cn(
				"mt-0 select-none text-center text-inno-micro leading-[18px] tracking-[0.04em] text-inno-text-subtle [:lang(en)_&]:tracking-[0.01em]",
				className,
			)}
		>
			{t("chat.aiDisclaimer", "内容由 AI 生成，请仔细甄别")}
		</p>
	);
}
