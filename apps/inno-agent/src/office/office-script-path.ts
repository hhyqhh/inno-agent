import { join } from "node:path";

/** External Python cannot resolve Electron's virtual ASAR paths. */
export function officeScriptPath(codeDir: string, script: "pptx_to_svg.py" | "uno-bridge.py"): string {
	return join(codeDir.replace(/(^|[\\/])app\.asar(?=[\\/]|$)/, "$1app.asar.unpacked"), "scripts", script);
}
