// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import { findWordAt, findWordInSelection, relocateWord } from "./webview-spellword";

const word = (text: string, offset: number) => findWordAt(text, offset)?.word ?? null;

describe("findWordAt", () => {
    const text = "the qiuck brown";
    it("finds the word at its start, middle, and end", () => {
        expect(findWordAt(text, 4)).toEqual({ start: 4, end: 9, word: "qiuck" });
        expect(word(text, 6)).toBe("qiuck");
        expect(word(text, 8)).toBe("qiuck");
    });
    it("counts an offset just past the last letter", () => {
        expect(word(text, 9)).toBe("qiuck");
        expect(word(text, text.length)).toBe("brown");
    });
    it("prefers the word starting at the offset over the one ending there", () => {
        expect(word("ab-cd", 2)).toBe("ab");
        expect(word("ab-cd", 3)).toBe("cd");
    });
    it("keeps inner apostrophes", () => {
        expect(findWordAt("I don't know", 4)).toEqual({ start: 2, end: 7, word: "don't" });
    });
    it("trims neighboring punctuation and trailing apostrophes", () => {
        expect(findWordAt("(helo), ok", 3)).toEqual({ start: 1, end: 5, word: "helo" });
        expect(findWordAt("the dogs' bone", 6)).toEqual({ start: 4, end: 8, word: "dogs" });
        expect(word("wat?", 3)).toBe("wat");
        expect(word("wat?", 4)).toBeNull();
    });
    it("returns null for whitespace away from words", () => {
        expect(findWordAt("one   two", 4)).toBeNull();
        expect(findWordAt("   ", 1)).toBeNull();
        expect(findWordAt("", 0)).toBeNull();
    });
    it("handles out-of-range offsets", () => {
        expect(findWordAt("abc", -1)).toBeNull();
        expect(findWordAt("abc", 4)).toBeNull();
        expect(findWordAt(null, 0)).toBeNull();
    });
    it("handles non-ASCII letters", () => {
        expect(findWordAt("une café naïve", 6)).toEqual({ start: 4, end: 8, word: "café" });
        expect(word("une café naïve", 11)).toBe("naïve");
        expect(word("Привет мир", 2)).toBe("Привет");
    });
});

describe("findWordInSelection", () => {
    const text = "the qiuck brown fox";
    it("treats a collapsed selection as a caret", () => {
        expect(findWordInSelection(text, 6, 6)?.word).toBe("qiuck");
        expect(findWordInSelection(text, 9, 9)?.word).toBe("qiuck");
    });
    it("accepts a selection inside one word", () => {
        expect(findWordInSelection(text, 5, 7)?.word).toBe("qiuck");
    });
    it("accepts the exact word and a selection overlapping only one word", () => {
        expect(findWordInSelection(text, 4, 9)?.word).toBe("qiuck");
        expect(findWordInSelection(text, 3, 10)?.word).toBe("qiuck");
        expect(findWordInSelection(text, 7, 10)?.word).toBe("qiuck");
    });
    it("rejects a selection overlapping two words", () => {
        expect(findWordInSelection(text, 6, 12)).toBeNull();
        expect(findWordInSelection(text, 0, text.length)).toBeNull();
    });
    it("rejects a selection of only whitespace", () => {
        expect(findWordInSelection("one   two", 4, 5)).toBeNull();
    });
    it("normalizes a backwards selection", () => {
        expect(findWordInSelection(text, 9, 4)?.word).toBe("qiuck");
    });
});

describe("relocateWord", () => {
    it("keeps the original position when the word is still there", () => {
        expect(relocateWord("a teh b", 2, "teh")).toBe(2);
    });
    it("finds the nearest whole-word match after the text moved", () => {
        expect(relocateWord("xx a teh b teh", 2, "teh")).toBe(5);
        expect(relocateWord("teh a b c d e teh", 14, "teh")).toBe(14);
    });
    it("ignores matches that are part of a larger word", () => {
        expect(relocateWord("tehran", 0, "teh")).toBe(-1);
    });
    it("returns -1 when the word is gone", () => {
        expect(relocateWord("fixed now", 0, "teh")).toBe(-1);
    });
});
