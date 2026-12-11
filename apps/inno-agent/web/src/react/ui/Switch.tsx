interface SwitchProps {
	checked: boolean;
	onChange: (value: boolean) => void;
	disabled?: boolean;
	"aria-label"?: string;
	className?: string;
}

/**
 * Controlled toggle switch. Routes through --inno-* theme vars so all 4 themes
 * render correctly (the old inline version used a hardcoded slate color for OFF).
 * Press feedback uses scale(0.97) + custom ease-out per Emil's principles.
 */
export function Switch({ checked, onChange, disabled, "aria-label": ariaLabel, className = "" }: SwitchProps) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={ariaLabel}
			disabled={disabled}
			onClick={() => onChange(!checked)}
			className={`relative inline-flex h-[22px] w-[40px] flex-shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 active:scale-[0.97] ${
				checked ? "bg-[var(--inno-switch-on)]" : "bg-[var(--inno-switch-off)]"
			} ${className}`}
			style={{ transitionTimingFunction: "var(--inno-ease-out)", transitionDuration: "var(--inno-dur-ui)" }}
		>
			<span
				className={`inline-block h-[18px] w-[18px] transform rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.18)] transition-transform ${checked ? "translate-x-[20px]" : "translate-x-[2px]"}`}
				style={{ transitionTimingFunction: "var(--inno-ease-out)", transitionDuration: "var(--inno-dur-ui)" }}
			/>
		</button>
	);
}
