// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as electron from "electron";
import { FastAverageColor } from "fast-average-color";
import fs from "fs";
import * as child_process from "node:child_process";
import * as path from "path";
import { PNG } from "pngjs";
import { Readable } from "stream";
import { ClientService } from "../frontend/app/store/services";
import { RpcApi } from "../frontend/app/store/wshclientapi";
import { getWebServerEndpoint } from "../frontend/util/endpoints";
import * as keyutil from "../frontend/util/keyutil";
import { fireAndForget, parseDataUrl } from "../frontend/util/util";
import { isWaveContextUrl } from "../frontend/util/wavecontextdomain";
import {
    incrementTermCommandsDurable,
    incrementTermCommandsRemote,
    incrementTermCommandsRun,
    incrementTermCommandsWsl,
    setWasActive,
} from "./emain-activity";
import { createBuilderWindow, getAllBuilderWindows, getBuilderWindowByWebContentsId } from "./emain-builder";
import { callWithOriginalXdgCurrentDesktopAsync, unamePlatform } from "./emain-platform";
import { getWaveTabViewByWebContentsId } from "./emain-tabview";
import { handleCtrlShiftState } from "./emain-util";
import { getWaveVersion } from "./emain-wavesrv";
import { getBlockIdByWebContentsId } from "./emain-web";
import { getWaveContextDomains, openExternalUrl } from "./emain-webview-links";
import { buildWebviewMenuItems, isValidSpellTarget, mergeSpellTarget, WebviewSpellTarget } from "./emain-webview-menu";
import { createNewWaveWindow, getWaveWindowByTabId, getWaveWindowByWebContentsId } from "./emain-window";
import { ElectronWshClient } from "./emain-wsh";

const WaveContextBlockIdAttempts = 15;
const WaveContextBlockIdRetryMs = 200;
const SpellTargetTimeoutMs = 150;

const electronApp = electron.app;

// Registered per renderer: the main window and Builder register different key lists, and one must not replace the other.
const webviewKeysByRenderer = new Map<number, { keys: string[]; widgetKeys: string[] }>();

type SpellTargetRequest = {
    wcId: number;
    resolve: (target: WebviewSpellTarget) => void;
};

let nextSpellTargetReqId = 1;
const spellTargetRequests = new Map<number, SpellTargetRequest>();
// Only a replacement main asked for may fall back to wc.insertText, so a page cannot inject text on its own.
const pendingSpellInserts = new Map<number, { targetId: number; value: string }>();

export function openBuilderWindow(appId?: string) {
    const normalizedAppId = appId || "";
    const existingBuilderWindows = getAllBuilderWindows();
    const existingWindow = existingBuilderWindows.find((win) => win.builderAppId === normalizedAppId);
    if (existingWindow) {
        existingWindow.focus();
        return;
    }
    fireAndForget(() => createBuilderWindow(normalizedAppId));
}

type UrlInSessionResult = {
    stream: Readable;
    mimeType: string;
    fileName: string;
};

function getSingleHeaderVal(headers: Record<string, string | string[]>, key: string): string {
    const val = headers[key];
    if (val == null) {
        return null;
    }
    if (Array.isArray(val)) {
        return val[0];
    }
    return val;
}

function cleanMimeType(mimeType: string): string {
    if (mimeType == null) {
        return null;
    }
    const parts = mimeType.split(";");
    return parts[0].trim();
}

function getFileNameFromUrl(url: string): string {
    try {
        const pathname = new URL(url).pathname;
        const filename = pathname.substring(pathname.lastIndexOf("/") + 1);
        return filename;
    } catch (e) {
        return null;
    }
}

function getUrlInSession(session: Electron.Session, url: string): Promise<UrlInSessionResult> {
    return new Promise((resolve, reject) => {
        if (url.startsWith("data:")) {
            try {
                const parsed = parseDataUrl(url);
                const buffer = Buffer.from(parsed.buffer);
                const readable = Readable.from(buffer);
                resolve({ stream: readable, mimeType: parsed.mimeType, fileName: "image" });
            } catch (err) {
                return reject(err);
            }
            return;
        }
        const request = electron.net.request({
            url,
            method: "GET",
            session,
        });
        const readable = new Readable({
            read() {},
        });
        request.on("response", (response) => {
            const statusCode = response.statusCode;
            if (statusCode < 200 || statusCode >= 300) {
                readable.destroy();
                request.abort();
                reject(new Error(`HTTP request failed with status ${statusCode}: ${response.statusMessage || ""}`));
                return;
            }

            const mimeType = cleanMimeType(getSingleHeaderVal(response.headers, "content-type"));
            const fileName = getFileNameFromUrl(url) || "image";
            response.on("data", (chunk) => {
                readable.push(chunk);
            });
            response.on("end", () => {
                readable.push(null);
                resolve({ stream: readable, mimeType, fileName });
            });
            response.on("error", (err) => {
                readable.destroy(err);
                reject(err);
            });
        });
        request.on("error", (err) => {
            readable.destroy(err);
            reject(err);
        });
        request.end();
    });
}

function saveImageFileWithNativeDialog(
    sender: electron.WebContents,
    defaultFileName: string,
    mimeType: string,
    readStream: Readable
) {
    if (defaultFileName == null || defaultFileName == "") {
        defaultFileName = "image";
    }
    const ww = electron.BrowserWindow.fromWebContents(sender);
    if (ww == null) {
        readStream.destroy();
        return;
    }
    const mimeToExtension: { [key: string]: string } = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/gif": "gif",
        "image/webp": "webp",
        "image/bmp": "bmp",
        "image/tiff": "tiff",
        "image/heic": "heic",
        "image/svg+xml": "svg",
    };
    function addExtensionIfNeeded(fileName: string, mimeType: string): string {
        const extension = mimeToExtension[mimeType];
        if (!path.extname(fileName) && extension) {
            return `${fileName}.${extension}`;
        }
        return fileName;
    }
    defaultFileName = addExtensionIfNeeded(defaultFileName, mimeType);
    electron.dialog
        .showSaveDialog(ww, {
            title: "Save Image",
            defaultPath: defaultFileName,
            filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic"] }],
        })
        .then((file) => {
            if (file.canceled) {
                readStream.destroy();
                return;
            }
            const writeStream = fs.createWriteStream(file.filePath);
            readStream.pipe(writeStream);
            writeStream.on("finish", () => {
                console.log("saved file", file.filePath);
            });
            writeStream.on("error", (err) => {
                console.log("error saving file (writeStream)", err);
                readStream.destroy();
            });
            readStream.on("error", (err) => {
                console.error("error saving file (readStream)", err);
                writeStream.destroy();
            });
        })
        .catch((err) => {
            console.log("error trying to save file", err);
        });
}

// The webview preload records which misspelled word the right-click targets (click point first, then caret or
// selection), because Chromium's misspelledWord is only set when the selection lines up with the whole word.
function requestSpellTarget(wc: electron.WebContents, params: electron.ContextMenuParams): Promise<WebviewSpellTarget> {
    if (!params.isEditable || (params.frame != null && params.frame !== wc.mainFrame)) {
        return Promise.resolve(null);
    }
    const reqId = nextSpellTargetReqId++;
    return new Promise((resolve) => {
        const timeoutId = setTimeout(() => {
            spellTargetRequests.delete(reqId);
            resolve(null);
        }, SpellTargetTimeoutMs);
        spellTargetRequests.set(reqId, {
            wcId: wc.id,
            resolve: (target) => {
                clearTimeout(timeoutId);
                spellTargetRequests.delete(reqId);
                resolve(target);
            },
        });
        wc.send("webview-spell-target-request", reqId);
    });
}

export async function showWebviewContextMenu(wc: electron.WebContents, params: electron.ContextMenuParams) {
    const spellTarget = await requestSpellTarget(wc, params);
    if (wc.isDestroyed()) {
        return;
    }
    const hostWc = wc.hostWebContents;
    const win = hostWc == null || hostWc.isDestroyed() ? null : getWaveWindowByWebContentsId(hostWc.id);
    if (win == null) {
        return;
    }
    const menuParams = mergeSpellTarget(
        {
            ...params,
            canGoBack: wc.navigationHistory.canGoBack(),
            canGoForward: wc.navigationHistory.canGoForward(),
        },
        spellTarget
    );
    const targetId = spellTarget?.id;
    const descs = buildWebviewMenuItems(menuParams);
    const linkURL = params.linkURL;
    const srcURL = params.srcURL;
    const menu = new electron.Menu();
    for (const desc of descs) {
        if (desc.action === "separator") {
            menu.append(new electron.MenuItem({ type: "separator" }));
            continue;
        }
        let click: () => void;
        if (desc.action === "open-link") {
            click = () => openExternalUrl(linkURL);
        } else if (desc.action === "copy-link") {
            click = () => electron.clipboard.writeText(linkURL);
        } else if (desc.action === "save-image") {
            click = () => {
                if (wc.isDestroyed() || hostWc.isDestroyed()) {
                    return;
                }
                getUrlInSession(wc.session, srcURL)
                    .then((result) => {
                        saveImageFileWithNativeDialog(hostWc, result.fileName, result.mimeType, result.stream);
                    })
                    .catch((e) => {
                        console.log("error getting image", e);
                    });
            };
        } else {
            click = () => {
                if (wc.isDestroyed()) {
                    return;
                }
                switch (desc.action) {
                    case "cut":
                        wc.cut();
                        break;
                    case "copy":
                        wc.copy();
                        break;
                    case "paste":
                        wc.paste();
                        break;
                    case "select-all":
                        wc.selectAll();
                        break;
                    case "replace-misspelling":
                        if (targetId == null) {
                            wc.replaceMisspelling(desc.value);
                            break;
                        }
                        pendingSpellInserts.set(wc.id, { targetId, value: desc.value });
                        wc.send("webview-spell-replace", targetId, desc.value);
                        break;
                    case "add-to-dictionary":
                        wc.session.addWordToSpellCheckerDictionary(menuParams.misspelledWord);
                        break;
                    case "back":
                        wc.navigationHistory.goBack();
                        break;
                    case "forward":
                        wc.navigationHistory.goForward();
                        break;
                    case "reload":
                        wc.reload();
                        break;
                    case "inspect":
                        wc.inspectElement(params.x, params.y);
                        break;
                }
            };
        }
        menu.append(new electron.MenuItem({ label: desc.label, enabled: desc.enabled !== false, click }));
    }
    menu.popup({ window: win });
}

export function initIpcHandlers() {
    electron.ipcMain.on("open-external", (event, url) => {
        if (url && typeof url === "string") {
            openExternalUrl(url);
        } else {
            console.error("Invalid URL received in open-external event:", url);
        }
    });

    electron.ipcMain.on("webview-mouse-navigate", (event: electron.IpcMainEvent, direction: string) => {
        if (direction === "back") {
            event.sender.navigationHistory.goBack();
        } else if (direction === "forward") {
            event.sender.navigationHistory.goForward();
        }
    });

    electron.ipcMain.on(
        "webview-spell-target-response",
        (event: electron.IpcMainEvent, reqId: unknown, target: unknown) => {
            if (typeof reqId !== "number") {
                return;
            }
            const req = spellTargetRequests.get(reqId);
            if (req == null || req.wcId !== event.sender.id) {
                return;
            }
            req.resolve(isValidSpellTarget(target) ? target : null);
        }
    );

    electron.ipcMain.on(
        "webview-spell-insert-text",
        (event: electron.IpcMainEvent, targetId: unknown, value: unknown) => {
            const sender = event.sender;
            const pending = pendingSpellInserts.get(sender.id);
            pendingSpellInserts.delete(sender.id);
            if (pending == null || pending.targetId !== targetId || pending.value !== value) {
                return;
            }
            if (sender.isDestroyed() || event.senderFrame !== sender.mainFrame) {
                return;
            }
            sender.insertText(pending.value);
        }
    );

    electron.ipcMain.handle("webview-get-wave-context", async (event): Promise<WaveContext | null> => {
        const sender = event.sender;
        const frame = event.senderFrame;
        if (sender == null || sender.isDestroyed() || sender.getType() !== "webview" || frame == null) {
            return null;
        }
        if (frame !== sender.mainFrame) {
            return null;
        }
        if (!isWaveContextUrl(frame.url, getWaveContextDomains())) {
            return null;
        }
        const hostWc = sender.hostWebContents;
        const tabView = hostWc == null ? null : getWaveTabViewByWebContentsId(hostWc.id);
        if (tabView == null || tabView.waveTabId == null) {
            return null;
        }
        const waveWindow = getWaveWindowByTabId(tabView.waveTabId);
        if (waveWindow == null) {
            return null;
        }
        try {
            // the renderer only publishes data-webcontentsid after the webview's dom-ready, so a page that
            // asks during initial load needs a short wait rather than a spurious null
            let blockId: string = null;
            for (let i = 0; i < WaveContextBlockIdAttempts && blockId == null; i++) {
                if (i > 0) {
                    await new Promise((resolve) => setTimeout(resolve, WaveContextBlockIdRetryMs));
                }
                if (sender.isDestroyed() || tabView.webContents.isDestroyed() || frame.url !== sender.mainFrame.url) {
                    return null;
                }
                blockId = await getBlockIdByWebContentsId(tabView.webContents, sender.id);
            }
            const clientData = await ClientService.GetClientData();
            // the page may have navigated while we were resolving ids
            if (blockId == null || sender.isDestroyed() || frame.url !== sender.mainFrame.url) {
                return null;
            }
            return {
                blockId,
                tabId: tabView.waveTabId,
                workspaceId: waveWindow.workspaceId,
                clientId: clientData.oid,
            };
        } catch (e) {
            console.log("error resolving wave context for webview", e);
            return null;
        }
    });

    electron.ipcMain.on("download", (event, payload) => {
        const baseName = encodeURIComponent(path.basename(payload.filePath));
        const streamingUrl =
            getWebServerEndpoint() + "/wave/stream-file/" + baseName + "?path=" + encodeURIComponent(payload.filePath);
        event.sender.downloadURL(streamingUrl);
    });

    electron.ipcMain.on("get-cursor-point", (event) => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (tabView == null) {
            event.returnValue = null;
            return;
        }
        const screenPoint = electron.screen.getCursorScreenPoint();
        const windowRect = tabView.getBounds();
        const retVal: Electron.Point = {
            x: screenPoint.x - windowRect.x,
            y: screenPoint.y - windowRect.y,
        };
        event.returnValue = retVal;
    });

    electron.ipcMain.handle("capture-screenshot", async (event, rect) => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (!tabView) {
            throw new Error("No tab view found for the given webContents id");
        }
        const image = await tabView.webContents.capturePage(rect);
        const base64String = image.toPNG().toString("base64");
        return `data:image/png;base64,${base64String}`;
    });

    electron.ipcMain.on("get-env", (event, varName) => {
        event.returnValue = process.env[varName] ?? null;
    });

    electron.ipcMain.on("get-about-modal-details", (event) => {
        event.returnValue = getWaveVersion() as AboutModalDetails;
    });

    electron.ipcMain.on("get-zoom-factor", (event) => {
        event.returnValue = event.sender.getZoomFactor();
    });

    const webviewKeyboardTargets = new Set<number>();
    electron.ipcMain.on("register-webview-keyboard-target", (event, guestId: number, useWidgetKeys: boolean) => {
        const parentWc = event.sender;
        const webviewWc = electron.webContents.fromId(guestId);
        if (webviewWc?.hostWebContents?.id !== parentWc.id || webviewKeyboardTargets.has(guestId)) {
            return;
        }
        webviewKeyboardTargets.add(guestId);
        webviewWc.on("before-input-event", (e, input) => {
            if (parentWc.isDestroyed() || !webviewWc.isFocused()) {
                return;
            }
            const waveEvent = keyutil.adaptFromElectronKeyEvent(input);
            handleCtrlShiftState(parentWc, waveEvent);
            if (input.type !== "keyDown") {
                return;
            }
            const registered = webviewKeysByRenderer.get(parentWc.id);
            const keyDescs = useWidgetKeys
                ? [...(registered?.keys ?? []), ...(registered?.widgetKeys ?? [])]
                : (registered?.keys ?? []);
            for (const keyDesc of keyDescs) {
                if (keyutil.checkKeyPressed(waveEvent, keyDesc)) {
                    e.preventDefault();
                    parentWc.send("reinject-key", waveEvent);
                    console.log("webview reinject-key", keyDesc);
                    return;
                }
            }
        });
        webviewWc.once("destroyed", () => {
            webviewKeyboardTargets.delete(guestId);
        });
    });

    electron.ipcMain.on("register-global-webview-keys", (event, keys: string[], widgetKeys?: string[]) => {
        const rendererId = event.sender.id;
        if (!webviewKeysByRenderer.has(rendererId)) {
            event.sender.once("destroyed", () => {
                webviewKeysByRenderer.delete(rendererId);
            });
        }
        webviewKeysByRenderer.set(rendererId, { keys: keys ?? [], widgetKeys: widgetKeys ?? [] });
    });

    electron.ipcMain.on("set-keyboard-chord-mode", (event) => {
        event.returnValue = null;
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        tabView?.setKeyboardChordMode(true);
    });

    electron.ipcMain.handle("set-is-active", () => {
        setWasActive(true);
    });

    const fac = new FastAverageColor();
    electron.ipcMain.on("update-window-controls-overlay", async (event, rect: Dimensions) => {
        if (unamePlatform === "darwin") return;
        try {
            const fullConfig = await RpcApi.GetFullConfigCommand(ElectronWshClient);
            if (fullConfig?.settings?.["window:nativetitlebar"] && unamePlatform !== "win32") return;

            const zoomFactor = event.sender.getZoomFactor();
            const electronRect: Electron.Rectangle = {
                x: rect.left * zoomFactor,
                y: rect.top * zoomFactor,
                height: rect.height * zoomFactor,
                width: rect.width * zoomFactor,
            };
            const overlay = await event.sender.capturePage(electronRect);
            const overlayBuffer = overlay.toPNG();
            const png = PNG.sync.read(overlayBuffer);
            const color = fac.prepareResult(fac.getColorFromArray4(png.data));
            const ww = getWaveWindowByWebContentsId(event.sender.id);
            if (ww == null) return;
            ww.setTitleBarOverlay({
                color: unamePlatform === "linux" ? color.rgba : "#00000000",
                symbolColor: color.isDark ? "white" : "black",
            });
        } catch (e) {
            console.error("Error updating window controls overlay:", e);
        }
    });

    electron.ipcMain.on("quicklook", (event, filePath: string) => {
        if (unamePlatform !== "darwin") return;
        child_process.execFile("/usr/bin/qlmanage", ["-p", filePath], (error, stdout, stderr) => {
            if (error) {
                console.error(`Error opening Quick Look: ${error}`);
            }
        });
    });

    electron.ipcMain.handle("clear-webview-storage", async (event, webContentsId: number) => {
        try {
            const wc = electron.webContents.fromId(webContentsId);
            if (wc && wc.session) {
                await wc.session.clearStorageData();
                console.log("Cleared cookies and storage for webContentsId:", webContentsId);
            }
        } catch (e) {
            console.error("Failed to clear cookies and storage:", e);
            throw e;
        }
    });

    electron.ipcMain.on("open-native-path", (event, filePath: string) => {
        console.log("open-native-path", filePath);
        filePath = filePath.replace("~", electronApp.getPath("home"));
        fireAndForget(() =>
            callWithOriginalXdgCurrentDesktopAsync(() =>
                electron.shell.openPath(filePath).then((excuse) => {
                    if (excuse) console.error(`Failed to open ${filePath} in native application: ${excuse}`);
                })
            )
        );
    });

    electron.ipcMain.on("set-window-init-status", (event, status: "ready" | "wave-ready") => {
        const tabView = getWaveTabViewByWebContentsId(event.sender.id);
        if (tabView != null && tabView.initResolve != null) {
            if (status === "ready") {
                tabView.initResolve();
                if (tabView.savedInitOpts) {
                    console.log("savedInitOpts calling wave-init", tabView.waveTabId);
                    tabView.webContents.send("wave-init", tabView.savedInitOpts);
                }
            } else if (status === "wave-ready") {
                tabView.waveReadyResolve();
            }
            return;
        }

        const builderWindow = getBuilderWindowByWebContentsId(event.sender.id);
        if (builderWindow != null) {
            if (status === "ready") {
                if (builderWindow.savedInitOpts) {
                    console.log("savedInitOpts calling builder-init", builderWindow.savedInitOpts.builderId);
                    builderWindow.webContents.send("builder-init", builderWindow.savedInitOpts);
                }
            }
            return;
        }

        console.log("set-window-init-status: no window found for webContentsId", event.sender.id);
    });

    electron.ipcMain.on("fe-log", (event, logStr: string) => {
        console.log("fe-log", logStr);
    });

    electron.ipcMain.on(
        "increment-term-commands",
        (event, opts?: { isRemote?: boolean; isWsl?: boolean; isDurable?: boolean }) => {
            incrementTermCommandsRun();
            if (opts?.isRemote) {
                incrementTermCommandsRemote();
            }
            if (opts?.isWsl) {
                incrementTermCommandsWsl();
            }
            if (opts?.isDurable) {
                incrementTermCommandsDurable();
            }
        }
    );

    electron.ipcMain.on("native-paste", (event) => {
        event.sender.paste();
    });

    electron.ipcMain.on("open-builder", (event, appId?: string) => {
        openBuilderWindow(appId);
    });

    electron.ipcMain.on("set-builder-window-appid", (event, appId: string) => {
        const bw = getBuilderWindowByWebContentsId(event.sender.id);
        if (bw == null) {
            return;
        }
        bw.builderAppId = appId;
        console.log("set-builder-window-appid", bw.builderId, appId);
    });

    electron.ipcMain.on("open-new-window", () => fireAndForget(createNewWaveWindow));

    electron.ipcMain.on("close-builder-window", async (event) => {
        const bw = getBuilderWindowByWebContentsId(event.sender.id);
        if (bw == null) {
            return;
        }
        const builderId = bw.builderId;
        if (builderId) {
            try {
                await RpcApi.SetRTInfoCommand(ElectronWshClient, {
                    oref: `builder:${builderId}`,
                    data: {} as ObjRTInfo,
                    delete: true,
                });
            } catch (e) {
                console.error("Error deleting builder rtinfo:", e);
            }
        }
        const wc = bw.webContents;
        if (wc.isDevToolsOpened()) {
            wc.closeDevTools();
        }
        for (const guest of electron.webContents.getAllWebContents()) {
            if (guest.getType() === "webview" && guest.hostWebContents?.id === wc.id) {
                if (guest.isDevToolsOpened()) {
                    guest.closeDevTools();
                }
            }
        }
        bw.destroy();
    });

    electron.ipcMain.on("do-refresh", (event) => {
        event.sender.reloadIgnoringCache();
    });

    electron.ipcMain.handle("save-text-file", async (event, fileName: string, content: string) => {
        const ww = electron.BrowserWindow.fromWebContents(event.sender);
        if (ww == null) {
            return false;
        }
        const result = await electron.dialog.showSaveDialog(ww, {
            title: "Save Scrollback",
            defaultPath: fileName || "session.log",
            filters: [{ name: "Text Files", extensions: ["txt", "log"] }],
        });
        if (result.canceled || !result.filePath) {
            return false;
        }
        try {
            await fs.promises.writeFile(result.filePath, content, "utf-8");
            console.log("saved scrollback to", result.filePath);
            return true;
        } catch (err) {
            console.error("error saving scrollback file", err);
            return false;
        }
    });
}
