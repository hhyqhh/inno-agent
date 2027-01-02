import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { upsertNotice } from "./NoticeHost.js";

/** Share feedback across chat messages and code blocks, including edited drafts. */
export function useCopyText() {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	const timer = useRef<number | undefined>(undefined);

	useEffect(() => () => window.clearTimeout(timer.current), []);

	const copyText = useCallback(async (text: string) => {
		// The old button-only checkmark disappeared when the pointer left the
		// message. Report the result independently, only after the write settles.
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			window.clearTimeout(timer.current);
			setCopied(false);
			upsertNotice("clipboard:chat", {
				scope: "chat", tone: "danger", title: t("common.copyFailed", "复制失败"), duration: 3500,
			});
			return;
		}
		upsertNotice("clipboard:chat", {
			scope: "chat", tone: "success", title: t("common.copiedToClipboard", "已复制到剪贴板"), duration: 2000,
		});
		setCopied(true);
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => setCopied(false), 1600);
	}, [t]);

	return { copied, copyText };
}
