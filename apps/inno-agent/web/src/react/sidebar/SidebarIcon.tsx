// All glyphs share the same 24-unit grid, including the dynamic queue marker.
const glyphs = {
	search: <>
		<circle cx="10.4" cy="10.4" r="7.3" />
		<path d="m16 16 5 5" />
	</>,
	messages: <>
		<path d="M14 15H9l-5.5 3 .8-4.2A5 5 0 0 1 2 9.5V8a5 5 0 0 1 5-5h7a5 5 0 0 1 5 5v2a5 5 0 0 1-5 5Z" />
		<path d="M10.4 18.1c.9.7 1.8 1 3.4 1H16l4.7 2.3-.6-3.7a5.3 5.3 0 0 0 1.6-5.8M7.5 9h6" />
	</>,
	more: <>
		<g stroke="none" fill="currentColor">
			<circle cx="4.6" cy="12" r="1.7" />
			<circle cx="12" cy="12" r="1.7" />
			<circle cx="19.4" cy="12" r="1.7" />
		</g>
	</>,
	arrow: <>
		<path d="m6.5 9.5 5.5 5.5 5.5-5.5" strokeWidth="1.8" />
	</>,
	createFolder: <>
		<path d="M10 19H5a2.5 2.5 0 0 1-2.5-2.5v-10A2.5 2.5 0 0 1 5 4h4l2.6 2.5H19a2 2 0 0 1 2 2v2M13 16.5h9M17.5 12v9" />
	</>,
	sort: <>
		<path d="M3 5h11M3 11h8m-8 6h5m10-12v14m-3.8-3.8L18 19l3.8-3.8" />
	</>,
	open: <>
		<path d="M3 17V6.5A2.5 2.5 0 0 1 5.5 4H10l2.4 2.5h6.1a2 2 0 0 1 2 2" />
		<path d="M3 17.5 4.9 11a1.7 1.7 0 0 1 1.7-1.3h14.1c1 0 1.6.8 1.3 1.8l-1.9 6.3a2.5 2.5 0 0 1-2.4 1.8H5.1A2.1 2.1 0 0 1 3 17.5Z" fill="currentColor" fillOpacity=".09" />
	</>,
	addChat: <>
		<path d="M16 18H9l-5.5 3 .9-5A5 5 0 0 1 2.5 12V8.5a5 5 0 0 1 5-5H16a5 5 0 0 1 5 5V13a5 5 0 0 1-5 5Z" />
		<path d="M8 10.7h7.4M11.7 7v7.4" />
	</>,
	pin: <>
		<path d="m11 3 10 10-3.2.6-3 3-.2 3.2L4.2 9.4l3.2-.2 3-3L11 3Z" fill="currentColor" fillOpacity=".12" />
		<path d="m9.3 14.7-6.5 6.5" />
	</>,
	closed: <>
		<path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2.4 2.5h6.1A2.5 2.5 0 0 1 21 9v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17Z" fill="currentColor" fillOpacity=".06" />
	</>,
	workspaces: <>
		<path d="M3 8h18v9.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" fill="currentColor" fillOpacity=".09" />
		<path d="M3 9V6a2 2 0 0 1 2-2h4.5l2.2 2.2H19a2 2 0 0 1 2 2M8 12h8m-8 3.5h5" />
	</>,
	scheduler: <>
		<rect x="3" y="5" width="18" height="16" rx="3" />
		<path d="M3.5 9.5h17M7.5 3v4M16.5 3v4M8.7 15.4l2.1 2.1 4.5-4.5" strokeWidth="1.8" />
	</>,
	wechat: <>
		<g fill="currentColor" stroke="none">
			<path fillRule="evenodd" d="M1 9.3C1 5.2 4.7 2 9.4 2c4.5 0 8.1 2.8 8.5 6.4-5.6-1.3-10.8 2.3-10.4 7.8l-1.3-.4-3.4 1.9.8-3.3A6.9 6.9 0 0 1 1 9.3ZM5.5 7.4a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Zm5.6 0a1.2 1.2 0 1 0 2.4 0 1.2 1.2 0 1 0-2.4 0Z" />
			<path fillRule="evenodd" d="M23 15.3c0-3.3-3.1-6-7-6s-7.1 2.7-7.1 6 3.2 6.1 7.1 6.1c1 0 1.9-.2 2.8-.5l2.8 1.5-.7-2.8a5.6 5.6 0 0 0 2.1-4.3Zm-10.5-1.6a1.1 1.1 0 1 0 2.2 0 1.1 1.1 0 1 0-2.2 0Zm4.8 0a1.1 1.1 0 1 0 2.2 0 1.1 1.1 0 1 0-2.2 0Z" />
		</g>
	</>,
	feishu: <>
		<g stroke="none">
			<path fill="currentColor" d="M1 9c4 2 8.6 3.8 13.5 4.7C18 14.4 21 13 23 11c-1.7 5.7-5.1 10-9.3 10-5.5 0-8.5-7.2-12.7-12Z" />
			<path fill="var(--inno-feishu-wing)" d="M1 2.4c3.5.2 6.8 1.2 9.5 3.3l4.2 3.7c2.5 2 5.6 1.4 8.3.4-6 6-14 1.3-22-7.4Z" />
			<path fill="currentColor" d="M12 5c3.2.6 7.4.8 10.8-.8-1.8 4.7-5.5 7.5-10.8.8Z" />
		</g>
	</>,
	qq: <>
		<path fill="currentColor" stroke="none" d="M12 1.6c-4.6 0-6.6 3.5-6.8 7.5L4 11.6c-2 3.4-2.4 6.1-1.3 6.4.6.2 1.4-.7 2.4-2a8 8 0 0 0 2.1 3.4C4 20.3 4.1 22 8 22c1.7 0 3.1-.3 4-.8.9.5 2.3.8 4 .8 3.9 0 4-1.7.8-2.6a8 8 0 0 0 2.1-3.4c1 1.3 1.8 2.2 2.4 2 1.1-.3.7-3-1.3-6.4l-1.2-2.5c-.2-4-2.2-7.5-6.8-7.5Z" />
		<g fill="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" stroke="none">
			<ellipse cx="12" cy="15.5" rx="4.8" ry="4.2" />
			<ellipse cx="10" cy="7.5" rx="1" ry="1.5" />
			<ellipse cx="14" cy="7.5" rx="1" ry="1.5" />
		</g>
		<path stroke="var(--inno-qq-scarf)" strokeWidth="2.2" d="M6.3 11q5.7 2 11.4 0" />
	</>,
	cli: <>
		<rect x="2" y="3.5" width="20" height="17" rx="3.5" />
		<path d="m6 8.5 3.5 3.5L6 15.5M12.5 16H18" />
	</>,
	unknown: <>
		<circle cx="12" cy="12" r="9" />
		<path d="M9 9a3 3 0 1 1 5 2.3c-1.3 1-2 1-2 2.5M12 17h.01" />
	</>,
	device: <>
		<rect x="4" y="4" width="16" height="12" rx="2" />
		<path d="M1.8 19h20.4M9 16h6" />
	</>,
	time: <>
		<circle cx="12" cy="12" r="9" />
		<path d="M12 6.5V12l4 2.4" />
	</>,
	completed: <>
		<path stroke="none" fill="currentColor" d="M7 2.8h10A5.2 5.2 0 0 1 22.2 8v6a5.2 5.2 0 0 1-5.2 5.2h-6L5 22v-3.2A5.2 5.2 0 0 1 1.8 14V8A5.2 5.2 0 0 1 7 2.8Z" />
		<path stroke="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" strokeWidth="2.25" d="m7.4 11.1 3 3 6.1-6.3" />
	</>,
	incomplete: <>
		<path stroke="none" fill="currentColor" d="M7 2.8h10A5.2 5.2 0 0 1 22.2 8v6a5.2 5.2 0 0 1-5.2 5.2h-6L5 22v-3.2A5.2 5.2 0 0 1 1.8 14V8A5.2 5.2 0 0 1 7 2.8Z" />
		<path stroke="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" strokeWidth="2.25" d="M12 7.2v4.6" />
		<circle cx="12" cy="15.1" r="1.25" fill="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" stroke="none" />
	</>,
	waiting_answer: <>
		<path stroke="none" fill="currentColor" d="M7 2.8h10A5.2 5.2 0 0 1 22.2 8v6a5.2 5.2 0 0 1-3.2 4.8V22l-6-2.8H7A5.2 5.2 0 0 1 1.8 14V8A5.2 5.2 0 0 1 7 2.8Z" />
		<path d="M8.95 8.35C9.18 6.7 10.52 5.88 12.12 5.88c1.87 0 3.07 1.03 3.07 2.58 0 2.5-3.2 2.34-3.2 4.3" stroke="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" strokeWidth="2.2" />
		<circle cx="12" cy="16.15" r="1.3" fill="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" stroke="none" />
	</>,
	running: <>
		<path fill="currentColor" stroke="none" d="M7 2.8h10A5.2 5.2 0 0 1 22.2 8v6a5.2 5.2 0 0 1-5.2 5.2h-6L5 22v-3.2A5.2 5.2 0 0 1 1.8 14V8A5.2 5.2 0 0 1 7 2.8Z" />
		<g fill="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" stroke="none">
			<circle cx="6.9" cy="11.2" r="1.45" />
			<circle cx="12" cy="11.2" r="1.45" />
			<circle cx="17.1" cy="11.2" r="1.45" />
		</g>
	</>,
	pending_takeover: <>
		<path d="M10.4 15.3 3 19l2.3-7L3 5l17.5 6.3M5.3 12h5" transform="translate(-1 -2)" />
		<circle cx="16.7" cy="16.6" r="5" />
		<path d="M16.7 14v2.8l1.7 1.1" />
	</>,
	draft: <>
		<path d="M12 20h9" />
		<path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" fill="currentColor" fillOpacity=".12" />
	</>,
};

function QueueMarker({ rank }: { rank?: number }) {
	const wide = rank !== undefined && rank >= 10;
	return (
		<>
			<g fill="currentColor" stroke="none">
				<circle cx="3.2" cy="5.1" r="1.4" />
				<circle cx="3.2" cy="10.6" r="1.4" />
				<circle cx="3.2" cy="16.1" r="1.4" />
				{wide ? <rect x="6" y="8.5" width="18" height="15" rx="5" /> : <circle cx="16.4" cy="15.9" r="7.45" />}
			</g>
			<path strokeWidth="2.1" d="M7.1 5.1h11M7.1 10.6h3.3m-3.3 5.5h1.1" />
			{rank && rank > 0 ? (
				<text x={wide ? 15 : 16.4} y={wide ? 19.7 : 20.25} textAnchor="middle" fontFamily="system-ui,sans-serif"
					fontSize={rank > 99 ? 8.5 : wide ? 11 : 13} fontWeight="600" fill="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" stroke="none">
					{rank > 99 ? "99+" : rank}
				</text>
			) : <path stroke="var(--sidebar-icon-cutout, var(--inno-sidebar-bg))" strokeWidth="2.1" d="M16.55 12.1v3.75l2.6 1.55" />}
		</>
	);
}

export function SidebarIcon({ name, size = 16, rank }: {
	name: keyof typeof glyphs | "queued";
	size?: number;
	rank?: number;
}) {
	return (
		<svg data-sidebar-icon={name} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
			fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
			{name === "queued" ? <QueueMarker rank={rank} /> : glyphs[name]}
		</svg>
	);
}
