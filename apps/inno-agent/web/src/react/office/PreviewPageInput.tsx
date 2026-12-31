import { useTranslation } from "react-i18next";
import { Input } from "../ui/index.js";

export function PreviewPageInput({ value, page, disabled, onChange, onNavigate }: {
	value: string;
	page: number;
	disabled?: boolean;
	onChange: (value: string) => void;
	onNavigate: (page: number) => void;
}) {
	const { t } = useTranslation();
	return (
		<Input
			size="sm"
			variant="bare"
			className="inno-pdf-page-input h-6 w-10 rounded-full px-1 text-center tabular-nums enabled:hover:bg-inno-surface focus:bg-inno-surface focus:outline-1 focus:outline-inno-border-strong @max-[461px]:w-[34px]"
			aria-label={t("preview.currentPage")}
			inputMode="numeric"
			value={value}
			disabled={disabled}
			onChange={(event) => onChange(event.target.value)}
			onFocus={(event) => event.target.select()}
			onBlur={() => onNavigate(Number(value))}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					onNavigate(Number(value));
				}
				if (event.key === "Escape") onChange(String(page));
			}}
		/>
	);
}
