// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { ipcRenderer, webFrame } from "electron";
import { findWordAt, findWordInSelection, relocateWord, WordSpan } from "./webview-spellword";

type TextControl = HTMLInputElement | HTMLTextAreaElement;

type SpellTarget = {
    id: number;
    time: number;
    element: HTMLElement;
    textNode: Text;
    start: number;
    word: string;
};

type Candidate = {
    span: WordSpan;
    textNode: Text;
};

const TextInputTypes = new Set(["text", "search", "url", "tel"]);
// The browser context-menu event follows the DOM contextmenu event almost immediately; anything older is
// left over from an earlier right-click (for example one inside an iframe, which this preload never sees).
const MaxTargetAgeMs = 2000;

let nextTargetId = 1;
let pendingTarget: SpellTarget = null;

function isTextControl(el: Element): el is TextControl {
    if (el instanceof HTMLTextAreaElement) {
        return true;
    }
    return el instanceof HTMLInputElement && TextInputTypes.has(el.type);
}

function findEditableHost(target: EventTarget): HTMLElement {
    if (!(target instanceof Element)) {
        return null;
    }
    if (isTextControl(target)) {
        return target.readOnly || target.disabled ? null : target;
    }
    if (!(target instanceof HTMLElement) || !target.isContentEditable) {
        return null;
    }
    let host = target;
    while (host.parentElement != null && host.parentElement.isContentEditable) {
        host = host.parentElement;
    }
    return host;
}

function controlCandidates(el: TextControl, event: MouseEvent): Candidate[] {
    const text = el.value;
    const result: Candidate[] = [];
    const pos = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    if (pos != null && pos.offsetNode === el) {
        result.push({ span: findWordAt(text, pos.offset), textNode: null });
    }
    if (document.activeElement === el) {
        result.push({ span: findWordInSelection(text, el.selectionStart, el.selectionEnd), textNode: null });
    }
    return result;
}

function contentEditableCandidates(host: HTMLElement, event: MouseEvent): Candidate[] {
    const result: Candidate[] = [];
    const pos = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    if (pos != null && pos.offsetNode instanceof Text && host.contains(pos.offsetNode)) {
        result.push({ span: findWordAt(pos.offsetNode.data, pos.offset), textNode: pos.offsetNode });
    }
    const sel = document.getSelection();
    if (sel == null || sel.rangeCount === 0) {
        return result;
    }
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    // selections spanning several text nodes are skipped; they rarely sit inside a single word
    if (node !== range.endContainer || !(node instanceof Text) || !host.contains(node)) {
        return result;
    }
    result.push({ span: findWordInSelection(node.data, range.startOffset, range.endOffset), textNode: node });
    return result;
}

function onContextMenu(event: MouseEvent) {
    if (!event.isTrusted) {
        return;
    }
    const id = nextTargetId++;
    pendingTarget = null;
    const host = findEditableHost(event.target);
    if (host == null) {
        return;
    }
    const candidates = isTextControl(host) ? controlCandidates(host, event) : contentEditableCandidates(host, event);
    for (const cand of candidates) {
        if (cand.span == null || !webFrame.isWordMisspelled(cand.span.word)) {
            continue;
        }
        pendingTarget = {
            id,
            time: Date.now(),
            element: host,
            textNode: cand.textNode,
            start: cand.span.start,
            word: cand.span.word,
        };
        return;
    }
}

function onTargetRequest(_event: Electron.IpcRendererEvent, reqId: unknown) {
    if (typeof reqId !== "number") {
        return;
    }
    const target = pendingTarget;
    if (target == null || Date.now() - target.time > MaxTargetAgeMs) {
        ipcRenderer.send("webview-spell-target-response", reqId, null);
        return;
    }
    const suggestions = webFrame.getWordSuggestions(target.word);
    ipcRenderer.send("webview-spell-target-response", reqId, { id: target.id, word: target.word, suggestions });
}

function selectControlWord(target: SpellTarget): boolean {
    const el = target.element as TextControl;
    if (!el.isConnected) {
        return false;
    }
    const start = relocateWord(el.value, target.start, target.word);
    if (start < 0) {
        return false;
    }
    el.focus({ preventScroll: true });
    el.setSelectionRange(start, start + target.word.length);
    return true;
}

function selectContentEditableWord(target: SpellTarget): boolean {
    const node = target.textNode;
    if (node == null || !node.isConnected || !target.element.contains(node)) {
        return false;
    }
    const start = relocateWord(node.data, target.start, target.word);
    if (start < 0) {
        return false;
    }
    target.element.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + target.word.length);
    const sel = document.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
}

function onReplaceRequest(_event: Electron.IpcRendererEvent, targetId: unknown, value: unknown) {
    const target = pendingTarget;
    if (target == null || targetId !== target.id || typeof value !== "string") {
        return;
    }
    pendingTarget = null;
    const selected = target.textNode == null ? selectControlWord(target) : selectContentEditableWord(target);
    if (!selected) {
        return;
    }
    // insertText goes through the editing pipeline: it is undoable and fires input, which framework-controlled
    // inputs (React etc.) rely on. If it is refused, main inserts via the browser instead.
    if (document.execCommand("insertText", false, value)) {
        return;
    }
    ipcRenderer.send("webview-spell-insert-text", targetId, value);
}

export function initWebviewSpellTargeting() {
    document.addEventListener("contextmenu", onContextMenu, { capture: true });
    ipcRenderer.on("webview-spell-target-request", onTargetRequest);
    ipcRenderer.on("webview-spell-replace", onReplaceRequest);
}
