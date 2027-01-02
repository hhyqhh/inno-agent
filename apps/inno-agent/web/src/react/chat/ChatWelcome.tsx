import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useViewMotion } from "../ui/index.js";
import { useWelcomePointerGlow } from "../home/useWelcomePointerGlow.js";
import { TerminalDrawer } from "../terminal/TerminalDrawer.js";
import { isReducedMotionPreferred } from "../../utils/reduce-motion.js";

export type WelcomeGreetingPeriod = "morning" | "noon" | "afternoon" | "evening" | "lateNight";

/** Standalone welcome screens have no navigation shell or startup overlay. */
export const WelcomeIntroContext = createContext(true);

export function getWelcomeGreetingPeriod(date: Date = new Date()): WelcomeGreetingPeriod {
	const hour = date.getHours();
	if (hour >= 5 && hour < 11) return "morning";
	if (hour >= 11 && hour < 14) return "noon";
	if (hour >= 14 && hour < 18) return "afternoon";
	if (hour >= 18) return "evening";
	return "lateNight";
}

interface ChatWelcomeProps {
	busyBlocker: ReactNode;
	composer: ReactNode;
	skillBar?: ReactNode;
	shortcuts?: ReactNode;
	organizerOpen?: boolean;
	organizer?: ReactNode;
	compactHome?: boolean;
	wsError: string;
	/** Floating notice rendered over the welcome area. */
	topOverlay?: ReactNode;
}

export function ChatWelcome({
	busyBlocker,
	composer,
	skillBar,
	shortcuts,
	organizerOpen = false,
	organizer,
	compactHome = false,
	wsError,
	topOverlay,
}: ChatWelcomeProps) {
	const introReady = useContext(WelcomeIntroContext);
	const { t } = useTranslation();
	const iaGradId = useId();
	const accentGradId = useId();
	const sectionRef = useRef<HTMLElement | null>(null);
	const [greetingPeriod, setGreetingPeriod] = useState<WelcomeGreetingPeriod>(() =>
		getWelcomeGreetingPeriod(),
	);

	const managing = Boolean(organizerOpen && organizer);
	const pageRef = useViewMotion(managing, "sheet", managing ? 1 : 0);
	useWelcomePointerGlow(sectionRef, !organizerOpen);

	useEffect(() => {
		const refreshPeriod = () => {
			setGreetingPeriod((prev) => {
				const next = getWelcomeGreetingPeriod();
				return prev === next ? prev : next;
			});
		};
		const intervalId = window.setInterval(refreshPeriod, 60_000);
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") {
				refreshPeriod();
			}
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			window.clearInterval(intervalId);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, []);

	useLayoutEffect(() => {
		const section = sectionRef.current;
		if (!section || !introReady || isReducedMotionPreferred()) return;
		// Set the CSS trigger before the first visible paint. Ending or cancelling
		// an entrance never needs to render the composer or dashboard again.
		section.setAttribute("data-intro", "");
		const controller = new AbortController();
		const done = () => {
			window.clearTimeout(timer);
			section.removeAttribute("data-intro");
			controller.abort();
		};
		const timer = window.setTimeout(done, 1500);
		section.addEventListener(
			"animationend",
			(event) => {
				if (event.animationName === "innoWelcomeRise" && (event.target as Element | null)?.classList.contains("inno-home-brief-right")) {
					done();
				}
			},
			{ signal: controller.signal },
		);
		for (const type of ["pointerdown", "keydown", "focusin"] as const) {
			section.addEventListener(type, done, { capture: true, signal: controller.signal });
		}
		return done;
	}, [introReady]);

	const hasDashboard = Boolean(shortcuts) || Boolean(skillBar);
	const greeting = t(`welcome.greeting.${greetingPeriod}`);
	const greetingHighlight = t("welcome.greetingHighlight", "");
	const highlightIndex = greetingHighlight ? greeting.indexOf(greetingHighlight) : -1;
	const greetingContent = highlightIndex >= 0 ? (
		<>
			{greeting.slice(0, highlightIndex)}
			<span className="inno-welcome-accent relative inline-block">
				{greetingHighlight}
				<svg
					aria-hidden="true"
					viewBox="0 0 120 12"
					preserveAspectRatio="none"
					className="inno-welcome-accent-line pointer-events-none absolute -bottom-[0.09em] -left-[0.04em] h-[0.28em] w-[calc(100%+0.08em)] overflow-visible [:lang(en)_&]:-bottom-[0.14em]"
				>
					<defs>
						<linearGradient id={accentGradId} x1="0" y1="0" x2="120" y2="0" gradientUnits="userSpaceOnUse">
							<stop stopColor="#74cef8" />
							<stop offset=".43" stopColor="#7599ff" />
							<stop offset=".78" stopColor="#c095fd" />
							<stop offset="1" stopColor="#ffbc72" />
						</linearGradient>
					</defs>
					<path
						className="inno-welcome-accent-stroke"
						d="M2.5 9.6C38 2.4 82 2.2 117.5 8.2"
						pathLength={100}
						fill="none"
						stroke={`url(#${accentGradId})`}
						strokeOpacity=".9"
						strokeWidth="3.2"
						strokeLinecap="round"
						vectorEffect="non-scaling-stroke"
					/>
				</svg>
			</span>
			{greeting.slice(highlightIndex + greetingHighlight.length)}
		</>
	) : greeting;

	return (
		<section
			ref={sectionRef}
			className={`inno-chat-welcome-section relative isolate flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--inno-chat-bg)] ${compactHome ? "inno-welcome--compact" : ""}`}
		>
			{!organizerOpen ? <div className="inno-welcome-glide-orb" aria-hidden="true" /> : null}
			<div className="inno-chat-top-drag-region [.app-layout--desktop_&]:relative [.app-layout--desktop_&]:z-[2] [.app-layout--desktop_&]:h-[var(--inno-window-chrome-height)] [.app-layout--desktop_&]:flex-[0_0_var(--inno-window-chrome-height)] [.app-layout--desktop_&]:[-webkit-app-region:drag] [.app-layout--desktop.app-layout--chat_&]:hidden" aria-hidden="true" />
			{topOverlay}
			{organizerOpen && organizer ? (
				<div ref={pageRef} className="inno-stable-scroll relative z-[1] flex min-h-0 flex-1 overflow-y-auto px-4 [container-type:inline-size] [container-name:welcome]">
					{organizer}
				</div>
			) : (
				<div ref={pageRef} className="inno-chat-welcome-viewport relative z-[1] flex min-h-0 flex-1 justify-center overflow-hidden px-4 [container-type:size] [container-name:welcome]">
					<div className={`inno-chat-welcome-layout grid h-full min-h-0 w-full max-w-[760px] grid-rows-[minmax(0,1fr)_auto_minmax(0,1fr)] py-8 ${hasDashboard ? "inno-chat-welcome-layout--brief" : ""}`}>
						<div className={`inno-chat-welcome-stage relative row-start-2 mx-auto w-[min(100%,620px)] ${hasDashboard ? "inno-chat-welcome-stage--brief flex h-full min-h-0 w-full flex-1 flex-col" : ""}`}>
							<div className={`inno-chat-welcome-heading flex select-none flex-col items-center text-center ${hasDashboard ? "relative mb-[29px] flex-none" : "absolute inset-x-0 bottom-[calc(100%+18px)] [.app-layout--desktop.app-layout--chat_&]:bottom-[calc(100%+30px)]"}`}>
								{/* Fixed bottom-anchored slot in dashboard mode keeps composer Y locked while heading scales horizontally; brief expand/collapse still shifts the whole stage via transform. */}
								<div className={hasDashboard ? "flex h-[49px] w-full items-end justify-center" : "contents"}>
									<h1 className="inno-welcome-title relative mx-auto flex w-fit items-center gap-[0.34em] whitespace-nowrap text-[length:clamp(22px,calc(12px_+_3.4cqi),34px)] font-semibold leading-[1.43] tracking-[0.02em] text-[var(--inno-text)] [:lang(en)_&]:text-[length:clamp(15px,4.2cqi,30px)]">
										<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 44" className="inno-welcome-mark h-[1.15em] w-[1.32em] shrink-0 overflow-visible">
											<defs>
												<linearGradient id={iaGradId} x1="1" y1="7" x2="45" y2="38" gradientUnits="userSpaceOnUse">
													<stop stopColor="#28a5fc" />
													<stop offset=".52" stopColor="#397bff" />
													<stop offset="1" stopColor="#6159f4" />
												</linearGradient>
											</defs>
											<path
												className="inno-welcome-mark-stroke"
												d="M4.5 36.6 17.8 8.3M17 36.6 28.95 11.15Q30.65 7.55 32.35 11.15L44.3 36.6"
												pathLength={100}
												fill="none"
												stroke={`url(#${iaGradId})`}
												strokeWidth="5.1"
												strokeLinecap="round"
												strokeLinejoin="round"
											/>
											<path className="inno-welcome-mark-facet" fill="#5680ff" d="M29.18 27.9Q30.65 25.15 32.12 27.9L36.08 35.8Q37.15 38.05 34.58 38.05H26.72Q24.15 38.05 25.22 35.8Z" />
											<path className="inno-welcome-mark-star" fill="#6b6bfa" d="M43.6 1.5Q44 .25 44.4 1.5Q45.45 6.3 50.35 7.55Q51.55 7.99 50.35 8.4Q45.45 9.65 44.4 14.45Q44 15.7 43.6 14.45Q42.4 9.65 37.65 8.4Q36.45 8 37.65 7.55Q42.4 6.3 43.6 1.5Z" />
										</svg>
										<span>{greetingContent}</span>
									</h1>
								</div>

								{busyBlocker}
							</div>

							{composer}
							{skillBar}

							{wsError ? (
								<p className={`inno-chat-welcome-error text-center text-xs text-[var(--inno-danger)] ${hasDashboard ? "mt-2.5 flex-none" : "absolute inset-x-0 top-[calc(100%+50px)]"}`}>
									{wsError}
								</p>
							) : null}
							{shortcuts}
						</div>
					</div>
				</div>
			)}
			<TerminalDrawer />
		</section>
	);
}
