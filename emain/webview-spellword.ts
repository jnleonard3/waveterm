// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

export type WordSpan = {
    start: number;
    end: number;
    word: string;
};

const LeadingNonWordRe = /^[^\p{L}\p{N}]*/u;
const TrailingNonWordRe = /[^\p{L}\p{N}]*$/u;

type WordSegment = {
    segment: string;
    index: number;
    isWordLike?: boolean;
};

type WordSegmenter = {
    segment(text: string): Iterable<WordSegment>;
};

let segmenter: WordSegmenter = null;

// The project's TS lib predates ES2022 Intl typings, but Intl.Segmenter exists in both Electron and Node.
function getSegmenter(): WordSegmenter {
    if (segmenter == null) {
        segmenter = new (Intl as any).Segmenter(undefined, { granularity: "word" });
    }
    return segmenter;
}

function trimSpan(text: string, start: number, end: number): WordSpan {
    const raw = text.slice(start, end);
    const newStart = start + raw.match(LeadingNonWordRe)[0].length;
    const newEnd = end - raw.match(TrailingNonWordRe)[0].length;
    if (newEnd <= newStart) {
        return null;
    }
    return { start: newStart, end: newEnd, word: text.slice(newStart, newEnd) };
}

export function getWordSpans(text: string): WordSpan[] {
    if (text == null || text === "") {
        return [];
    }
    const spans: WordSpan[] = [];
    for (const seg of getSegmenter().segment(text)) {
        if (!seg.isWordLike) {
            continue;
        }
        const span = trimSpan(text, seg.index, seg.index + seg.segment.length);
        if (span != null) {
            spans.push(span);
        }
    }
    return spans;
}

// The end offset is inclusive so a caret sitting just past the last letter still counts as inside the word.
// When the offset touches two words, the one that starts at the offset wins over the one that ends there.
export function findWordAt(text: string, offset: number): WordSpan {
    if (offset == null || offset < 0 || text == null || offset > text.length) {
        return null;
    }
    let endingHere: WordSpan = null;
    for (const span of getWordSpans(text)) {
        if (span.start <= offset && offset < span.end) {
            return span;
        }
        if (span.end === offset) {
            endingHere = span;
        }
    }
    return endingHere;
}

// A range selection targets a word only when it overlaps exactly one word (which includes lying inside it).
export function findWordInSelection(text: string, selStart: number, selEnd: number): WordSpan {
    if (selStart == null || selEnd == null || text == null) {
        return null;
    }
    const start = Math.min(selStart, selEnd);
    const end = Math.max(selStart, selEnd);
    if (start === end) {
        return findWordAt(text, start);
    }
    const overlapping = getWordSpans(text).filter((span) => span.start < end && span.end > start);
    if (overlapping.length !== 1) {
        return null;
    }
    return overlapping[0];
}

export function isSpanAt(text: string, start: number, word: string): boolean {
    if (text == null || start < 0 || text.slice(start, start + word.length) !== word) {
        return false;
    }
    const span = findWordAt(text, start);
    return span != null && span.start === start && span.word === word;
}

// The text may have changed since the menu opened, so look for the same whole word nearest to where it was.
export function relocateWord(text: string, start: number, word: string): number {
    if (text == null || word == null || word === "") {
        return -1;
    }
    if (isSpanAt(text, start, word)) {
        return start;
    }
    let best = -1;
    for (const span of getWordSpans(text)) {
        if (span.word !== word) {
            continue;
        }
        if (best === -1 || Math.abs(span.start - start) < Math.abs(best - start)) {
            best = span.start;
        }
    }
    return best;
}
