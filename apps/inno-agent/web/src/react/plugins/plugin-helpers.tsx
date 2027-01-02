import type { ReactNode } from "react";
import type { LibreOfficeInstallProgress } from "../../types/plugins.js";

export function StatusPill({
	tone,
	children,
}: {
	tone: "success" | "warning" | "danger" | "neutral";
	children: ReactNode;
}) {
	const colorMap = {
		success: "var(--inno-success)",
		warning: "var(--inno-warning)",
		danger: "var(--inno-danger)",
		neutral: "var(--inno-text-muted)",
	};
	const color = colorMap[tone];
	return (
		<span
			className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
			style={{
				color,
				background: `color-mix(in srgb, ${color} 12%, transparent)`,
			}}
		>
			{children}
		</span>
	);
}

export function formatBytesMb(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isProgressActive(progress: LibreOfficeInstallProgress | null | undefined): boolean {
	if (!progress) return false;
	return progress.stage === "downloading"
		|| progress.stage === "extracting"
		|| progress.stage === "configuring"
		|| progress.stage === "verifying";
}

export function getPlatformGuide(platform: string) {
	if (platform === "darwin") {
		return {
			platformLabel: "macOS",
			installCommand: "brew install --cask libreoffice",
			uninstallCommand: "brew uninstall --cask libreoffice",
			pathPlaceholder: "/Applications/LibreOffice.app/Contents/MacOS/soffice",
			downloadUrl: "https://www.libreoffice.org/download/download-libreoffice/",
		};
	}
	if (platform === "win32") {
		return {
			platformLabel: "Windows",
			installCommand: "winget install TheDocumentFoundation.LibreOffice",
			uninstallCommand: "winget uninstall TheDocumentFoundation.LibreOffice",
			pathPlaceholder: "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
			downloadUrl: "https://www.libreoffice.org/download/download-libreoffice/",
		};
	}
	return {
		platformLabel: "Linux",
		installCommand: "sudo apt-get update && sudo apt-get install -y libreoffice",
		uninstallCommand: "sudo apt-get remove -y libreoffice",
		pathPlaceholder: "/usr/bin/soffice",
		downloadUrl: "https://www.libreoffice.org/download/download-libreoffice/",
	};
}
