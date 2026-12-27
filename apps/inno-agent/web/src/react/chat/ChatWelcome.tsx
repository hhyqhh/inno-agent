import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { TerminalDrawer } from "../terminal/TerminalDrawer.js";

interface ChatWelcomeProps {
	questionHint: ReactNode;
	busyBlocker: ReactNode;
	composer: ReactNode;
	shortcuts?: ReactNode;
	wsError: string;
	/** Floating notice rendered over the welcome area. */
	topOverlay?: ReactNode;
}

export function ChatWelcome({
	questionHint,
	busyBlocker,
	composer,
	shortcuts,
	wsError,
	topOverlay,
}: ChatWelcomeProps) {
	const { t } = useTranslation();
	return (
		<section className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--inno-chat-bg)]">
			<div className="inno-chat-top-drag-region" aria-hidden="true" />
			{topOverlay}
			<div className="inno-chat-welcome-viewport relative z-[1] flex min-h-0 flex-1 justify-center overflow-hidden px-4 [container-type:size]">
				<div className="inno-chat-welcome-layout grid h-full min-h-0 w-full max-w-[760px] grid-rows-[minmax(0,1fr)_auto_minmax(0,1fr)] py-8">
					<div className="inno-chat-welcome-stage relative row-start-2 mx-auto w-[min(100%,620px)] [&>.inno-composer]:relative [&>.inno-composer>.inno-composer-subrow]:absolute [&>.inno-composer>.inno-composer-subrow]:inset-x-0 [&>.inno-composer>.inno-composer-subrow]:top-[calc(100%+10px)]">
						<div className="inno-chat-welcome-heading absolute inset-x-0 bottom-[calc(100%+18px)] flex select-none flex-col items-center text-center [.app-layout--desktop.app-layout--chat_&]:bottom-[calc(100%+30px)]">
							<div className="inno-chat-welcome-brand mb-4 flex h-12 w-12 select-none items-center justify-center rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] text-base font-semibold text-[var(--inno-text)] shadow-sm [.app-layout--desktop.app-layout--chat_&]:hidden">IA</div>
							<h1 className="whitespace-nowrap text-[length:clamp(24px,5.8cqi,28px)] font-medium tracking-wide text-[var(--inno-text)] [:lang(en)_&]:text-[length:clamp(18px,4.4cqi,28px)]">{t("welcome.greeting")}</h1>

							{questionHint}
							{busyBlocker}
						</div>

						{composer}

						{wsError ? <p className="inno-chat-welcome-error absolute inset-x-0 top-[calc(100%+50px)] text-center text-xs text-[var(--inno-danger)]">{wsError}</p> : null}
						{shortcuts}
					</div>
				</div>
			</div>
			<TerminalDrawer />
		</section>
	);
}
