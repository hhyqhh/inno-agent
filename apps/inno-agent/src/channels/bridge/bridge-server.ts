import type { BridgeMessageBody, BridgeMessageResponse } from "./types.js";
import type { IncomingMessage, ChannelName } from "../types.js";
import type { PersonalChannelDispatcher } from "../personal-dispatcher.js";
import type { ChannelRegistry } from "../channel.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { channelsLogger as logger } from "../../logger.js";

const VALID_BRIDGE_CHANNELS = new Set<string>(["qq", "wechat"]);

export const BRIDGE_TOKEN_HEADER = "x-inno-bridge-token";

export interface BridgeServerOptions {
	token: string;
	channelRegistry: ChannelRegistry;
	dispatcher: PersonalChannelDispatcher;
}

export interface BridgeAuthHeaders {
	bridgeTokenHeader?: string;
	authorizationHeader?: string;
	/**
	 * Allow legacy `Authorization: Bearer <bridgeToken>` only when no global API
	 * token is configured and the dedicated bridge header is absent.
	 */
	allowBearerFallback?: boolean;
}

/** Constant-time token comparison via SHA-256 digests to avoid length leaks. */
export function verifyBridgeToken(candidate: string | null | undefined, expectedToken: string): boolean {
	if (!candidate || !expectedToken) return false;
	const hashA = createHash("sha256").update(candidate, "utf-8").digest();
	const hashB = createHash("sha256").update(expectedToken, "utf-8").digest();
	return timingSafeEqual(hashA, hashB);
}

/**
 * Extract the bridge token from request headers.
 * When `X-Inno-Bridge-Token` is present, never silently fall back to `Authorization`.
 */
export function extractBridgeToken(headers: BridgeAuthHeaders): string | null {
	if (headers.bridgeTokenHeader !== undefined) {
		const dedicated = headers.bridgeTokenHeader.trim();
		return dedicated || null;
	}
	if (!headers.allowBearerFallback) return null;
	const authHeader = headers.authorizationHeader;
	if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
	const bearer = authHeader.slice("Bearer ".length);
	return bearer || null;
}

export function dispatchBridgeMessage(
	opts: Pick<BridgeServerOptions, "channelRegistry" | "dispatcher">,
	body: unknown,
): { status: number; body: BridgeMessageResponse } {
	const msg = (body && typeof body === "object" ? body : {}) as BridgeMessageBody;
	if (!msg.channel || !msg.messageId || !msg.text) {
		return { status: 400, body: { ok: false, error: "Missing required fields: channel, messageId, text" } };
	}

	if (!VALID_BRIDGE_CHANNELS.has(msg.channel)) {
		return { status: 400, body: { ok: false, error: `Invalid bridge channel: ${msg.channel}` } };
	}

	const channel = opts.channelRegistry.get(msg.channel);
	if (!channel) {
		return { status: 400, body: { ok: false, error: `Channel ${msg.channel} not registered` } };
	}

	const incoming: IncomingMessage = {
		channel: msg.channel as ChannelName,
		messageId: msg.messageId,
		chatId: msg.chatId,
		userId: msg.userId,
		text: msg.text,
		attachments: msg.attachments,
		raw: msg.raw ?? msg,
	};

	opts.dispatcher.handle(channel, incoming).catch((err) => {
		logger.error({ err }, `bridge dispatch error for ${msg.channel}/${msg.messageId}`);
	});

	return { status: 200, body: { ok: true } };
}

export function handleBridgeMessage(
	opts: BridgeServerOptions,
	authHeader: string | BridgeAuthHeaders | undefined,
	body: unknown,
): { status: number; body: BridgeMessageResponse } {
	const candidate = typeof authHeader === "object" && authHeader !== null
		? extractBridgeToken(authHeader)
		: extractBridgeToken({ authorizationHeader: authHeader, allowBearerFallback: true });
	if (!verifyBridgeToken(candidate, opts.token)) {
		return { status: 401, body: { ok: false, error: "Unauthorized" } };
	}
	return dispatchBridgeMessage(opts, body);
}
