// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { WaveEnvContext } from "@/app/waveenv/waveenv";
import { makeMockWaveEnv } from "@/preview/mock/mockwaveenv";
import { atom } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeaderTextElems } from "./blockframe-header";
import { HeaderTextElem } from "./blockutil";

const BlockId = "header-text-block";

function renderHeader(viewText: HeaderElem[], handlesFrameText: boolean, frameText?: string): string {
    const env = makeMockWaveEnv({
        mockWaveObjs: {
            [`block:${BlockId}`]: {
                otype: "block",
                oid: BlockId,
                version: 1,
                meta: frameText == null ? {} : { "frame:text": frameText },
            } as Block,
        },
    });
    const viewModel = { viewText: atom(viewText), viewTextHandlesFrameText: handlesFrameText } as any as ViewModel;
    return renderToStaticMarkup(
        <WaveEnvContext.Provider value={env}>
            <HeaderTextElems viewModel={viewModel} blockId={BlockId} preview={false} />
        </WaveEnvContext.Provider>
    );
}

const TermElems: HeaderElem[] = [
    { elemtype: "text", text: "nightly", noGrow: true },
    { elemtype: "iconbutton", icon: "xmark-large", title: "Exit Code: 2", noAction: true },
];

describe("HeaderTextElems with frame:text", () => {
    it("keeps the icons of a view that handles frame:text itself", () => {
        const markup = renderHeader(TermElems, true, "ignored");
        expect(markup).toContain("nightly");
        expect(markup).toContain("Exit Code: 2");
        expect(markup).not.toContain("ignored");
    });

    it("replaces the whole header of a view that does not", () => {
        const markup = renderHeader(TermElems, false, "custom label");
        expect(markup).toContain("custom label");
        expect(markup).not.toContain("nightly");
        expect(markup).not.toContain("Exit Code: 2");
    });

    it("does not touch the header without frame:text", () => {
        const markup = renderHeader(TermElems, false);
        expect(markup).toContain("nightly");
        expect(markup).toContain("Exit Code: 2");
    });
});

describe("HeaderTextElem", () => {
    it("renders text without a click handler and tolerates a click", () => {
        const elem: HeaderElem = { elemtype: "text", text: "plain" };
        expect(renderToStaticMarkup(<HeaderTextElem elem={elem} preview={false} />)).toContain("plain");
        const tree = (HeaderTextElem as any).type({ elem, preview: false });
        const span = tree.props.children;
        expect(() => span.props.onClick({})).not.toThrow();
    });
});
