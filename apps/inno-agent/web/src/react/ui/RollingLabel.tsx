import { AnimatePresence, motion } from "motion/react";
import { useUITransition } from "./motion.js";

/**
 * Text that rolls upward when its content changes. The new label slides in
 * from below while the old one leaves upward, so a value that changes often
 * (a slider stop, a model name) reads as a replacement rather than a flash.
 * Renders a plain span under reduced motion.
 */
export function RollingLabel({ label, className = "" }: { label: string; className?: string }) {
	// Duration drops to 0 under reduced motion, so the text simply swaps.
	const transition = useUITransition("layout");
	return (
		<span className={`inno-ui-rolling-label${className ? ` ${className}` : ""}`} title={label}>
			<AnimatePresence initial={false} mode="popLayout">
				<motion.span
					key={label}
					className="inno-ui-rolling-label__item"
					initial={{ y: "0.75em", opacity: 0 }}
					animate={{ y: 0, opacity: 1 }}
					exit={{ y: "-0.75em", opacity: 0 }}
					transition={transition}
				>
					{label}
				</motion.span>
			</AnimatePresence>
		</span>
	);
}
