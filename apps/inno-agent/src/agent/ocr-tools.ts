/**
 * OCR tool — calls the Baidu PaddleOCR-VL API (async job: submit → poll → fetch
 * result). Used when the configured chat model cannot natively recognize
 * images. The agent is steered to this tool via the system prompt.
 *
 * API shape (reference: apps/inno-agent/temp-call-ocr-api.txt):
 *   POST {baseUrl}                  // submit job
 *     - URL mode:    JSON body { fileUrl, model, optionalPayload }
 *     - File mode:   multipart/form-data with `file`, `model`, `optionalPayload`
 *   GET  {baseUrl}/{jobId}          // poll status (pending/running/done/failed)
 *   GET  {data.resultUrl.jsonUrl}  // fetch newline-delimited JSON results
 *
 * The auth header is `Authorization: bearer {token}`.
 */

import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { isIP } from "node:net";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { str } from "@earendil-works/pi-schema";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import type { ConfigHolder } from "./config-holder.js";
import { resolveAllowedReadPathAsync } from "../utils/path-safety.js";
import { logger } from "../logger.js";

/** Default endpoint for the public PaddleOCR-VL service. */
export const DEFAULT_OCR_BASE_URL = "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs";
/** Default model identifier. */
const DEFAULT_OCR_MODEL = "PaddleOCR-VL-1.6";

/** Optional parsing flags passed through to the OCR backend. */
const OPTIONAL_PAYLOAD = {
	useDocOrientationClassify: false,
	useDocUnwarping: false,
	useChartRecognition: false,
};

/** Poll interval for job status. */
const POLL_INTERVAL_MS = 3_000;
/** Upper bound for the whole submit+poll cycle. */
const MAX_TOTAL_TIMEOUT_MS = 5 * 60_000;
/** Per-request network timeout. */
const REQUEST_TIMEOUT_MS = 60_000;
/** Hard cap on local image bytes buffered before multipart upload to OCR API. */
export const MAX_OCR_IMAGE_BYTES = 25 * 1024 * 1024;

export interface OcrApiConfig {
	token: string;
	model: string;
	baseUrl: string;
}

function resolveOcrConfig(holder: ConfigHolder): OcrApiConfig | undefined {
	const cfg = holder.current.ocrApi;
	if (!cfg || !cfg.token.trim()) return undefined;
	return {
		token: cfg.token.trim(),
		model: cfg.model?.trim() || DEFAULT_OCR_MODEL,
		baseUrl: cfg.baseUrl?.trim() || DEFAULT_OCR_BASE_URL,
	};
}

function authHeaders(token: string): Record<string, string> {
	return { Authorization: `bearer ${token}` };
}

function isHttpUrl(value: string): boolean {
	return /^https?:\/\//i.test(value);
}

function isBlockedIpv4Octets(a: number, b: number): boolean {
	if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true;
	return false;
}

function parseIpv6Hextets(raw: string): number[] | null {
	const clean = raw.split("%", 1)[0];
	const halves = clean.split("::");
	if (halves.length > 2) return null;
	const parseSide = (side: string): number[] | null => {
		if (!side) return [];
		const parts = side.split(":");
		const out: number[] = [];
		for (let i = 0; i < parts.length; i += 1) {
			const part = parts[i];
			if (part.includes(".") && i === parts.length - 1) {
				const octets = part.split(".").map((n) => Number.parseInt(n, 10));
				if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
				out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
			} else {
				if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
				out.push(Number.parseInt(part, 16));
			}
		}
		return out;
	};
	const left = parseSide(halves[0] ?? "");
	const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];
	if (!left || !right) return null;
	if (halves.length === 1) return left.length === 8 ? left : null;
	const missing = 8 - (left.length + right.length);
	if (missing < 1) return null;
	return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedHostnameOrIp(rawHost: string): boolean {
	const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "");
	if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
		return true;
	}
	const family = isIP(host);
	if (family === 4) {
		const [a, b] = host.split(".").map((n) => Number.parseInt(n, 10));
		return isBlockedIpv4Octets(a, b);
	}
	if (family === 6) {
		// Decode canonical hex hextets so ::ffff:7f00:1 / ::ffff:a9fe:a9fe are checked
		// just like dotted-quad ::ffff:127.0.0.1 / ::ffff:169.254.169.254.
		const h = parseIpv6Hextets(host);
		if (!h) return true;
		const isAllZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
		if (isAllZeroPrefix && (h[5] === 0 || h[5] === 0xffff)) {
			if (h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
			return isBlockedIpv4Octets(h[6] >> 8, h[6] & 0xff);
		}
		if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
		if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
		if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
	}
	return false;
}

function assertSafeRemoteHttpUrl(rawUrl: string, label: string): void {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error(`${label} URL 格式无效`);
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error(`${label} 仅支持 http/https URL`);
	}
	if (isBlockedHostnameOrIp(parsed.hostname)) {
		throw new Error(`${label} 不允许访问内网或本机地址`);
	}
}

/** Submit an OCR job. Returns the jobId. */
async function submitJob(
	cfg: OcrApiConfig,
	filePath: string,
	allowedDirs: readonly string[],
	signal: AbortSignal,
): Promise<string> {
	const headers = authHeaders(cfg.token);
	const endpoint = cfg.baseUrl;

	if (isHttpUrl(filePath)) {
		assertSafeRemoteHttpUrl(filePath, "图片");
		const body = {
			fileUrl: filePath,
			model: cfg.model,
			optionalPayload: OPTIONAL_PAYLOAD,
		};
		const resp = await fetch(endpoint, {
			method: "POST",
			headers: { ...headers, "Content-Type": "application/json" },
			body: JSON.stringify(body),
			signal,
		});
		const text = await resp.text();
		if (!resp.ok) throw new Error(`OCR submit failed: ${resp.status} ${text.slice(0, 500)}`);
		const data = JSON.parse(text) as { data?: { jobId?: string } };
		const jobId = data.data?.jobId;
		if (!jobId) throw new Error(`OCR submit: missing jobId in response: ${text.slice(0, 300)}`);
		return jobId;
	}

	// Local file mode — multipart/form-data with file, model, optionalPayload.
	const localPath = await resolveAllowedReadPathAsync(filePath, allowedDirs);
	let fileSize = -1;
	if (localPath) {
		try {
			const fileStat = await stat(localPath);
			if (fileStat.isFile()) fileSize = fileStat.size;
		} catch {
			fileSize = -1;
		}
	}
	if (!localPath || fileSize < 0) {
		throw new Error(`找不到合法工作区或附件中的图片文件：${basename(filePath)}`);
	}
	if (fileSize > MAX_OCR_IMAGE_BYTES) {
		throw new Error(`图片文件过大 (${(fileSize / (1024 * 1024)).toFixed(1)} MB)，OCR 上限为 ${MAX_OCR_IMAGE_BYTES / (1024 * 1024)} MB`);
	}
	const buffer = await readFile(localPath);
	// Guard against the file growing between stat() and readFile().
	if (buffer.byteLength > MAX_OCR_IMAGE_BYTES) {
		throw new Error(`图片文件过大 (${(buffer.byteLength / (1024 * 1024)).toFixed(1)} MB)，OCR 上限为 ${MAX_OCR_IMAGE_BYTES / (1024 * 1024)} MB`);
	}
	const form = new FormData();
	form.set("model", cfg.model);
	form.set("optionalPayload", JSON.stringify(OPTIONAL_PAYLOAD));
	// Uint8Array copy so the Blob owns a plain ArrayBuffer (not Node's pooled one).
	form.set("file", new Blob([new Uint8Array(buffer)]), basename(localPath));

	const resp = await fetch(endpoint, {
		method: "POST",
		headers, // fetch sets the multipart boundary automatically
		body: form,
		signal,
	});
	const text = await resp.text();
	if (!resp.ok) throw new Error(`OCR submit failed: ${resp.status} ${text.slice(0, 500)}`);
	const data = JSON.parse(text) as { data?: { jobId?: string } };
	const jobId = data.data?.jobId;
	if (!jobId) throw new Error(`OCR submit: missing jobId in response: ${text.slice(0, 300)}`);
	return jobId;
}

interface JobStatus {
	state: "pending" | "running" | "done" | "failed" | string;
	errorMsg?: string;
	resultUrl?: { jsonUrl?: string };
}

async function pollJob(cfg: OcrApiConfig, jobId: string, signal: AbortSignal): Promise<JobStatus> {
	const resp = await fetch(`${cfg.baseUrl}/${jobId}`, {
		method: "GET",
		headers: authHeaders(cfg.token),
		signal,
	});
	const text = await resp.text();
	if (!resp.ok) throw new Error(`OCR poll failed: ${resp.status} ${text.slice(0, 500)}`);
	const data = JSON.parse(text) as { data?: JobStatus };
	if (!data.data) throw new Error(`OCR poll: missing data in response: ${text.slice(0, 300)}`);
	return data.data;
}

/** Fetch the newline-delimited JSON result and assemble markdown per page. */
async function fetchResult(jsonUrl: string, signal: AbortSignal): Promise<string> {
	const resp = await fetch(jsonUrl, { signal });
	if (!resp.ok) throw new Error(`OCR result fetch failed: ${resp.status}`);
	const text = await resp.text();
	const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
	const pages: string[] = [];
	for (const line of lines) {
		let parsed: { result?: { layoutParsingResults?: Array<{ markdown?: { text?: string } }> } };
		try {
			parsed = JSON.parse(line);
		} catch {
			continue;
		}
		const results = parsed.result?.layoutParsingResults ?? [];
		for (const res of results) {
			const md = res.markdown?.text;
			if (md && md.trim()) pages.push(md);
		}
	}
	return pages.join("\n\n---\n\n");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolveSleep, reject) => {
		const t = setTimeout(resolveSleep, ms);
		signal.addEventListener(
			"abort",
			() => {
				clearTimeout(t);
				reject(new Error("aborted"));
			},
			{ once: true },
		);
	});
}

export interface OcrImageParams {
	filePath: string;
}

export interface OcrImageDeps {
	ocrConfig?: OcrApiConfig;
	workspaceDir: string;
	allowedReadDirs?: readonly string[];
}

/** Pure async domain kernel for `ocr_image`, decoupled from ConfigHolder and PI tool context. */
export async function executeOcrImage(params: OcrImageParams, deps: OcrImageDeps) {
	const filePath = String(params.filePath ?? "").trim();
	if (!filePath) {
		return {
			content: [{ type: "text" as const, text: "请提供 filePath（图片路径或 URL）。" }],
			details: { error: "missing_file_path" } as Record<string, unknown>,
		};
	}

	const cfg = deps.ocrConfig;
	if (!cfg) {
		return {
			content: [{
				type: "text" as const,
				text: "尚未配置 OCR API token。请在设置面板的「OCR API」卡片填入 token 后重试。",
			}],
			details: { error: "ocr_not_configured" } as Record<string, unknown>,
		};
	}

	const controller = new AbortController();
	const totalTimer = setTimeout(() => controller.abort(), MAX_TOTAL_TIMEOUT_MS);
	const signal = controller.signal;

	try {
		let jobId: string;
		const logTarget = isHttpUrl(filePath) ? "remote_url" : basename(filePath);
		try {
			jobId = await submitJob(cfg, filePath, [deps.workspaceDir, ...(deps.allowedReadDirs ?? [])], AbortSignal.timeout(REQUEST_TIMEOUT_MS));
		} catch (err) {
			logger.warn({ err, target: logTarget }, "ocr_image: submit failed");
			const msg = err instanceof Error ? err.message : String(err);
			return {
				content: [{ type: "text" as const, text: `OCR 任务提交失败：${msg}` }],
				details: { error: "submit_failed", message: msg } as Record<string, unknown>,
			};
		}
		logger.info({ jobId, target: logTarget }, "ocr_image: job submitted");

		let status: JobStatus;
		while (true) {
			await sleep(POLL_INTERVAL_MS, signal).catch(() => {
				throw new Error("OCR 轮询被中断（超时或取消）");
			});
			status = await pollJob(cfg, jobId, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
			if (status.state === "done") break;
			if (status.state === "failed") {
				const msg = status.errorMsg || "OCR 任务失败（未提供错误详情）";
				return {
					content: [{ type: "text" as const, text: `OCR 任务失败：${msg}` }],
					details: { error: "job_failed", jobId, message: msg } as Record<string, unknown>,
				};
			}
		}

		const jsonUrl = status.resultUrl?.jsonUrl;
		if (!jsonUrl) {
			return {
				content: [{ type: "text" as const, text: "OCR 任务完成但未返回结果 URL。" }],
				details: { error: "missing_result_url", jobId } as Record<string, unknown>,
			};
		}
		assertSafeRemoteHttpUrl(jsonUrl, "OCR 结果");

		const markdown = await fetchResult(jsonUrl, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
		if (!markdown.trim()) {
			return {
				content: [{ type: "text" as const, text: "OCR 完成，但未从图片中提取到任何文字。" }],
				details: { jobId, pages: 0 } as Record<string, unknown>,
			};
		}

		return {
			content: [{ type: "text" as const, text: markdown }],
			details: {
				jobId,
				pages: (markdown.match(/^---$/gm) || []).length + 1,
				textLength: markdown.length,
			} as Record<string, unknown>,
		};
	} catch (err) {
		logger.warn({ err }, "ocr_image: overall failed");
		const msg = err instanceof Error ? err.message : String(err);
		return {
			content: [{ type: "text" as const, text: `OCR 处理失败：${msg}` }],
			details: { error: "ocr_failed", message: msg } as Record<string, unknown>,
		};
	} finally {
		clearTimeout(totalTimer);
	}
}

/**
 * Create the OCR tool. Reads the API credentials live from configHolder so
 * settings changes take effect without a restart.
 */
export function createOcrTools(
	configHolder: ConfigHolder,
	getAllowedReadDirs?: () => Promise<readonly string[]> | readonly string[],
): ToolDefinition[] {
	const tool = defineInnoTool({
		name: "ocr_image",
		label: "图片文字识别 (OCR)",
		annotations: { readOnly: true, idempotent: true, external: true },
		description:
			"调用百度 vl-ocr（PaddleOCR-VL）API 提取图片中的文字，返回 markdown 文本。" +
			"仅当当前接入的模型不支持图片输入、无法直接看清图片，或图片识别失败时调用；若模型原生支持识图且可正常读取，直接处理无需调用。" +
			"用户通过对话框上传的图片路径会在本轮 prompt 开头以 `.chat-images/...` 列出，直接将该路径传给 filePath 即可；也支持其他工作区相对路径或 http(s) URL（支持 PNG/JPG/JPEG/GIF/WEBP/TIFF/PDF）。" +
			"若工具提示未配置 OCR API token，如实告知用户在设置中填入后重试。",
		parameters: toolObj({
			filePath: str({
				description: "要识别的图片路径（工作区相对路径、绝对路径或 http(s) URL）",
			}),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const workspaceDir = ctx.cwd || process.env.INNO_WORKSPACE_DIR || process.cwd();
			const extraDirs = getAllowedReadDirs ? await getAllowedReadDirs() : [];
			return executeOcrImage(params, {
				ocrConfig: resolveOcrConfig(configHolder),
				workspaceDir,
				allowedReadDirs: extraDirs,
			});
		},
	});

	return [tool];
}
