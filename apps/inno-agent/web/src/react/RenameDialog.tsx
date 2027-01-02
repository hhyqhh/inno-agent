import { useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Button, Dialog, IconButton, Input, pushNotice } from "./ui/index.js";

export interface RenameDialogProps {
	title: string;
	initialName: string;
	placeholder: string;
	failedTitle: string;
	maxLength?: number;
	onSubmit: (name: string) => Promise<void>;
	onClose: () => void;
}

/** Shared modal dialog for renaming conversations and workspaces. */
export function RenameDialog({
	title,
	initialName,
	placeholder,
	failedTitle,
	maxLength = 120,
	onSubmit,
	onClose,
}: RenameDialogProps) {
	const { t } = useTranslation();
	const [name, setName] = useState(initialName);
	const [saving, setSaving] = useState(false);

	const submit = async () => {
		const trimmed = name.trim();
		if (!trimmed || saving) return;
		setSaving(true);
		try {
			await onSubmit(trimmed);
			onClose();
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: failedTitle,
				description: err instanceof Error ? err.message : undefined,
			});
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog
			label={title}
			onClose={onClose}
			className="w-[min(400px,90vw)] inno-corner-dialog border border-inno-border bg-inno-surface px-6 pt-5 pb-5 [html[data-ui-scale=compact]_&]:px-5 [html[data-ui-scale=compact]_&]:pt-4 [html[data-ui-scale=compact]_&]:pb-4 text-inno-text shadow-inno-panel"
		>
			<form
				className="flex flex-col gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<header className="flex items-center justify-between gap-2">
					<h2 className="text-base font-semibold tracking-[-0.015em]">{title}</h2>
					<IconButton size="xs" shape="pill" aria-label={t("common.close")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				</header>
				<Input
					data-autofocus
					autoFocus
					maxLength={maxLength}
					value={name}
					className="inno-corner-md"
					onChange={(event) => setName(event.target.value)}
					placeholder={placeholder}
					aria-label={placeholder}
				/>
				<div className="flex justify-end gap-2">
					<Button type="button" variant="secondary" size="sm" shape="pill" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" size="sm" shape="pill" disabled={!name.trim() || saving}>
						{t("common.save")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
