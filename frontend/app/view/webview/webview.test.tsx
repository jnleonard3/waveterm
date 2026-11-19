// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { globalStore } from "@/app/store/jotaiStore";
import { makeMockWaveEnv } from "@/preview/mock/mockwaveenv";
import { renderToStaticMarkup } from "react-dom/server";
import { setKeyUtilPlatform } from "@/util/keyutil";
import { PlatformLinux, PlatformMacOS, setPlatform } from "@/util/platformutil";
import { afterEach, describe, expect, it, vi } from "vitest";
import { atom } from "jotai";
import { getWebPreviewDisplayUrl, WebViewModel, WebViewPreviewFallback } from "./webview";

describe("webview preview fallback", () => {
    it("shows the requested URL", () => {
        const markup = renderToStaticMarkup(<WebViewPreviewFallback url="https://waveterm.dev/docs" />);

        expect(markup).toContain("electron webview unavailable");
        expect(markup).toContain("https://waveterm.dev/docs");
    });

    it("falls back to about:blank when no URL is available", () => {
        expect(getWebPreviewDisplayUrl("")).toBe("about:blank");
        expect(getWebPreviewDisplayUrl(null)).toBe("about:blank");
    });

    it("uses the supplied env for homepage atoms and config updates", async () => {
        const blockId = "webview-env-block";
        const env = makeMockWaveEnv({
            settings: {
                "web:defaulturl": "https://default.example",
            },
            mockWaveObjs: {
                [`block:${blockId}`]: {
                    otype: "block",
                    oid: blockId,
                    version: 1,
                    meta: {
                        pinnedurl: "https://block.example",
                    },
                } as Block,
            },
        });
        const model = new WebViewModel({
            blockId,
            nodeModel: {
                isFocused: atom(true),
                focusNode: () => {},
            } as any,
            tabModel: {} as any,
            waveEnv: env,
        });

        expect(globalStore.get(model.homepageUrl)).toBe("https://block.example");

        await model.setHomepageUrl("https://global.example", "global");

        expect(globalStore.get(model.homepageUrl)).toBe("https://global.example");
        expect(globalStore.get(env.getSettingsKeyAtom("web:defaulturl"))).toBe("https://global.example");
        expect(globalStore.get(env.wos.getWaveObjectAtom<Block>(`block:${blockId}`))?.meta?.pinnedurl).toBeUndefined();
    });
});

describe("webview browser shortcuts", () => {
    function makeModel() {
        const env = makeMockWaveEnv({});
        const model = new WebViewModel({
            blockId: "webview-keys-block",
            nodeModel: { isFocused: atom(true), focusNode: () => {} } as any,
            tabModel: {} as any,
            waveEnv: env,
        });
        const reload = vi.fn();
        (model.webviewRef as any).current = { reload };
        const focus = vi.fn();
        const select = vi.fn();
        (model.urlInputRef as any).current = { focus, select };
        const searchAtoms = {
            isOpen: atom(false),
            focusInput: atom(0),
        };
        model.searchAtoms = searchAtoms as any;
        return { model, reload, focus, select, searchAtoms };
    }

    function ctrlKey(key: string, extra: Partial<WaveKeyboardEvent> = {}): WaveKeyboardEvent {
        return { control: true, key, code: key, type: "keydown", ...extra } as WaveKeyboardEvent;
    }

    function usePlatform(platform: NodeJS.Platform) {
        setPlatform(platform);
        setKeyUtilPlatform(platform);
    }

    afterEach(() => {
        usePlatform(PlatformMacOS);
    });

    it("maps Ctrl+F, Ctrl+R, F5 and Ctrl+L on Linux", () => {
        usePlatform(PlatformLinux);
        const { model, reload, focus, select, searchAtoms } = makeModel();

        expect(model.keyDownHandler(ctrlKey("f"))).toBe(true);
        expect(globalStore.get(searchAtoms.isOpen)).toBe(true);
        expect(model.keyDownHandler(ctrlKey("f"))).toBe(true);
        expect(globalStore.get(searchAtoms.focusInput)).toBe(1);

        expect(model.keyDownHandler(ctrlKey("r"))).toBe(true);
        expect(model.keyDownHandler({ key: "F5", code: "F5", type: "keydown" } as WaveKeyboardEvent)).toBe(true);
        expect(reload).toHaveBeenCalledTimes(2);

        expect(model.keyDownHandler(ctrlKey("l"))).toBe(true);
        expect(focus).toHaveBeenCalled();
        expect(select).toHaveBeenCalled();
    });

    it("leaves Ctrl+Shift+R for the Reload Tab menu item", () => {
        usePlatform(PlatformLinux);
        const { model, reload } = makeModel();

        expect(model.keyDownHandler(ctrlKey("R", { shift: true }))).toBe(false);
        expect(reload).not.toHaveBeenCalled();
    });

    it("does not alias Ctrl shortcuts on macOS", () => {
        usePlatform(PlatformMacOS);
        const { model, reload, searchAtoms } = makeModel();

        expect(model.keyDownHandler(ctrlKey("f"))).toBe(false);
        expect(model.keyDownHandler(ctrlKey("r"))).toBe(false);
        expect(reload).not.toHaveBeenCalled();
        expect(globalStore.get(searchAtoms.isOpen)).toBe(false);
    });

    it("keeps the Alt shortcuts on Linux", () => {
        usePlatform(PlatformLinux);
        const { model, reload } = makeModel();

        const ev = { alt: true, cmd: true, key: "r", code: "KeyR", type: "keydown" } as any;
        expect(model.keyDownHandler(ev)).toBe(true);
        expect(reload).toHaveBeenCalledTimes(1);
    });
});
