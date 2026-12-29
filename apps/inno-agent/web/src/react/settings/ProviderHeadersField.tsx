import { useTranslation } from "react-i18next";
import { Textarea } from "../ui/index.js";
import { SettingsFieldTile } from "./primitives.js";

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export function formatHeadersLines(headers?: Record<string, string>): string {
	if (!headers) return "";
	return Object.entries(headers)
		.map(([key, value]) => `${key}: ${value}`)
		.join("\n");
}

export function parseHeadersLines(
	text: string,
): { headers: Record<string, string>; invalidLine?: string } {
	const headers: Record<string, string> = {};
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (!line) continue;
		const colonIndex = line.indexOf(":");
		if (colonIndex <= 0) {
			return { headers: {}, invalidLine: line };
		}
		const key = line.slice(0, colonIndex).trim();
		const value = line.slice(colonIndex + 1).trim();
		if (!HEADER_NAME_RE.test(key)) {
			return { headers: {}, invalidLine: line };
		}
		headers[key] = value;
	}
	return { headers };
}

export function ProviderHeadersField({
	value,
	onChange,
}: {
	value: string;
	onChange: (next: string) => void;
}) {
	const { t } = useTranslation();
	return (
		<SettingsFieldTile
			label={t("settings.form.headers")}
			badge={t("common.optional", "可选")}
		>
			<Textarea
				variant="bare"
				className="min-h-16 resize-y font-mono text-xs"
				placeholder={t("settings.form.headersPlaceholder") ?? ""}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				spellCheck={false}
			/>
			<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
				{t("settings.form.headersHint")}
			</p>
		</SettingsFieldTile>
	);
}
