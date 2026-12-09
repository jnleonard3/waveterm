// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";

import { isLinkOpenModifierPressed } from "./termutil";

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
