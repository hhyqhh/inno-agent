import { isCloseDialogCopy } from "./ipc-security.js";
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const CLOSE_REQUEST_ACK_TIMEOUT_MS = 600;

const DEFAULT_CLOSE_DIALOG_COPY = {
	title: "关闭 Inno Agent",
	message: "要如何关闭 Inno Agent？",
	detail: "选择“关闭窗口”会让应用继续在后台运行；选择“退出应用”会停止后台服务。勾选“记住我的选择”后，下次将直接使用该选择，也可以在设置 > 通用中修改。",
	buttons: {
		hide: "关闭窗口",
		quit: "退出应用",
		cancel: "取消",
	},
	remember: "记住我的选择",
};

export function createCloseBehaviorController({
	ipcMain,
	dialog,
	desktopLogger,
	configPath,
	getMainWindow,
	isTrustedMainFrame,
	serverProcessManager,
	loadingOverlay,
	quitApplication,
}) {
	let closeDialogCopy = DEFAULT_CLOSE_DIALOG_COPY;
	let isCloseDialogOpen = false;
	let closeRequestAckTimer = null;

	const clearCloseRequestAckTimer = () => {
		if (closeRequestAckTimer) {
			clearTimeout(closeRequestAckTimer);
			closeRequestAckTimer = null;
		}
	};

	const resetState = () => {
		clearCloseRequestAckTimer();
		isCloseDialogOpen = false;
	};

	const getConfiguredCloseBehavior = () => {
		try {
			const raw = JSON.parse(readFileSync(configPath, "utf-8"));
			const behavior = raw?.ui?.closeBehavior;
			if (behavior === "hide" || behavior === "quit") return behavior;
		} catch {
			// Configuration may not exist during first launch.
		}
		return "ask";
	};

	const rememberCloseBehavior = async (closeBehavior) => {
		try {
			const response = await fetch(`http://127.0.0.1:${serverProcessManager.getPort()}/api/settings/close-behavior`, {
				method: "PUT",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${serverProcessManager.getApiToken()}`,
				},
				body: JSON.stringify({ closeBehavior }),
				signal: AbortSignal.timeout(2_000),
			});
			if (response.ok) return;
			throw new Error(`settings request failed with status ${response.status}`);
		} catch (error) {
			try {
				const raw = JSON.parse(readFileSync(configPath, "utf-8"));
				const ui = raw?.ui && typeof raw.ui === "object" && !Array.isArray(raw.ui) ? raw.ui : {};
				raw.ui = { ...ui, closeBehavior };
				const tmpPath = `${configPath}.${process.pid}.${randomUUID()}.tmp`;
				try {
					writeFileSync(tmpPath, `${JSON.stringify(raw, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
					renameSync(tmpPath, configPath);
					try { chmodSync(configPath, 0o600); } catch { /* best-effort on Windows */ }
				} catch (writeErr) {
					try { unlinkSync(tmpPath); } catch { /* best-effort cleanup */ }
					throw writeErr;
				}
			} catch (fallbackError) {
				desktopLogger.warn("failed to remember close behavior", { err: error, fallbackError });
			}
		}
	};

	const showNativeCloseDialog = async () => {
		const mainWindow = getMainWindow();
		if (!mainWindow || mainWindow.isDestroyed()) {
			isCloseDialogOpen = false;
			return;
		}
		try {
			const result = await dialog.showMessageBox(mainWindow, {
				type: "question",
				title: closeDialogCopy.title,
				message: closeDialogCopy.message,
				detail: closeDialogCopy.detail,
				buttons: [closeDialogCopy.buttons.hide, closeDialogCopy.buttons.quit, closeDialogCopy.buttons.cancel],
				defaultId: 0,
				cancelId: 2,
				checkboxLabel: closeDialogCopy.remember,
				noLink: true,
			});
			if (!getMainWindow() || getMainWindow().isDestroyed()) return;
			const selectedBehavior = result.response === 0 ? "hide" : result.response === 1 ? "quit" : null;
			if (!selectedBehavior) return;
			if (result.checkboxChecked) await rememberCloseBehavior(selectedBehavior);
			if (selectedBehavior === "hide") getMainWindow().hide();
			else quitApplication();
		} catch (error) {
			desktopLogger.warn("close confirmation failed", { err: error });
		} finally {
			isCloseDialogOpen = false;
		}
	};

	const askCloseBehavior = async () => {
		const mainWindow = getMainWindow();
		if (isCloseDialogOpen || !mainWindow || mainWindow.isDestroyed()) return;
		isCloseDialogOpen = true;
		if (serverProcessManager.isReady() && !loadingOverlay.hasView() && !mainWindow.webContents.isLoading()) {
			if (!mainWindow.isVisible()) mainWindow.show();
			mainWindow.focus();
			clearCloseRequestAckTimer();
			closeRequestAckTimer = setTimeout(() => {
				closeRequestAckTimer = null;
				if (!isCloseDialogOpen) return;
				void showNativeCloseDialog();
			}, CLOSE_REQUEST_ACK_TIMEOUT_MS);
			mainWindow.webContents.send("inno-close-request");
			return;
		}
		await showNativeCloseDialog();
	};

	const handleCloseResponse = async (event, payload) => {
		if (!isTrustedMainFrame(event)) return;
		clearCloseRequestAckTimer();
		isCloseDialogOpen = false;
		if (!payload || typeof payload !== "object") return;
		const { action, remember } = payload;
		if (action !== "hide" && action !== "quit") return;
		if (remember === true) await rememberCloseBehavior(action);
		const mainWindow = getMainWindow();
		if (!mainWindow || mainWindow.isDestroyed()) return;
		if (action === "hide") mainWindow.hide();
		else quitApplication();
	};

	ipcMain.on("inno-close-dialog-copy", (event, copy) => {
		if (!isTrustedMainFrame(event) || !isCloseDialogCopy(copy)) return;
		closeDialogCopy = {
			title: copy.title,
			message: copy.message,
			detail: copy.detail,
			buttons: { hide: copy.buttons.hide, quit: copy.buttons.quit, cancel: copy.buttons.cancel },
			remember: copy.remember,
		};
	});

	ipcMain.on("inno-close-request-ack", (event) => {
		if (!isTrustedMainFrame(event)) return;
		clearCloseRequestAckTimer();
	});
	ipcMain.handle("inno-close-response", handleCloseResponse);
	ipcMain.on("inno-close-response", (event, payload) => {
		void handleCloseResponse(event, payload);
	});

	return {
		clearCloseRequestAckTimer,
		getConfiguredCloseBehavior,
		askCloseBehavior,
		resetState,
	};
}
