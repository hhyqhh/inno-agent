import { memo } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import type { ModelSwitchNotice } from "../../types/chat.js";
import type { InnoModelInfo } from "../../types/settings.js";
import { formatModelSwitchNotice } from "../../utils/model-switch.js";

const EMPTY_MODELS: readonly InnoModelInfo[] = [];

export const ModelSwitchDivider = memo(function ModelSwitchDivider({
	notice,
	models = EMPTY_MODELS,
	animateEntry = false,
}: {
	notice: ModelSwitchNotice;
	models?: readonly InnoModelInfo[];
	animateEntry?: boolean;
}) {
	const { t } = useTranslation();
	const label = formatModelSwitchNotice(notice, models, t);
	if (!label) return null;

	return (
		<motion.div
			className="flex justify-center"
			initial={animateEntry ? { opacity: 0 } : false}
			animate={{ opacity: 1 }}
			transition={{ duration: 0.22, ease: "easeOut" }}
		>
			<div className="inno-compaction-divider flex items-center gap-2.5 w-full my-1 text-xs text-inno-text-subtle before:content-[''] before:flex-1 before:h-px before:bg-inno-border after:content-[''] after:flex-1 after:h-px after:bg-inno-border" role="status">
				<span className="text-center">{label}</span>
			</div>
		</motion.div>
	);
});
