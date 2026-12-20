// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";

import { getTermHeaderText, isLinkOpenModifierPressed } from "./termutil";

describe("isLinkOpenModifierPressed", () => {
    it("requires meta on macOS", () => {
        expect(isLinkOpenModifierPressed({ metaKey: true, ctrlKey: false }, "darwin")).toBe(true);
        expect(isLinkOpenModifierPressed({ metaKey: false, ctrlKey: true }, "darwin")).toBe(false);
        expect(isLinkOpenModifierPressed({ metaKey: false, ctrlKey: false }, "darwin")).toBe(false);
    });

    it("requires ctrl on other platforms", () => {
        expect(isLinkOpenModifierPressed({ metaKey: false, ctrlKey: true }, "linux")).toBe(true);
        expect(isLinkOpenModifierPressed({ metaKey: true, ctrlKey: false }, "win32")).toBe(false);
        expect(isLinkOpenModifierPressed({ metaKey: false, ctrlKey: false }, "linux")).toBe(false);
    });
});

describe("getTermHeaderText", () => {
    it("uses the command text without custom text", () => {
        expect(getTermHeaderText(null, "sh build.sh")).toBe("sh build.sh");
        expect(getTermHeaderText(undefined, "sh build.sh")).toBe("sh build.sh");
    });

    it("prefers custom text, including empty text", () => {
        expect(getTermHeaderText("nightly", "sh build.sh")).toBe("nightly");
        expect(getTermHeaderText("", "sh build.sh")).toBe("");
    });

    it("returns empty text when there is nothing to show", () => {
        expect(getTermHeaderText(null, null)).toBe("");
    });
});
