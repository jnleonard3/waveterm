// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { assert, test } from "vitest";
import { balanceNode, findNode, newLayoutNode, normalizeCollapsed } from "../lib/layoutNode";
import { collapseNodeToggle } from "../lib/layoutTree";
import { FlexDirection, LayoutTreeActionType } from "../lib/types";
import { computeChildRects } from "../lib/utils";
import { newLayoutTreeState } from "./model";

const Rect: Dimensions = { top: 0, left: 0, width: 1000, height: 600 };

test("computeChildRects - no collapsed children matches proportional layout", () => {
    const { rects, pixelToSizeRatio } = computeChildRects(Rect, false, [{ size: 10 }, { size: 30 }], 30);
    assert.equal(rects[0].height, 150);
    assert.equal(rects[1].height, 450);
    assert.equal(rects[1].top, 150);
    assert.equal(rects[0].width, 1000);
    assert.closeTo(pixelToSizeRatio, 40 / 600, 1e-9);
});

test("computeChildRects - one collapsed child in a column", () => {
    const { rects, pixelToSizeRatio } = computeChildRects(
        Rect,
        false,
        [{ size: 10 }, { size: 10, collapsed: true }],
        30
    );
    assert.equal(rects[0].height, 570);
    assert.equal(rects[1].height, 30);
    assert.equal(rects[1].top, 570);
    assert.closeTo(pixelToSizeRatio, 10 / 570, 1e-9);
});

test("computeChildRects - one collapsed child in a row", () => {
    const { rects } = computeChildRects(Rect, true, [{ size: 10, collapsed: true }, { size: 10 }, { size: 30 }], 30);
    assert.equal(rects[0].width, 30);
    assert.equal(rects[0].left, 0);
    assert.equal(rects[0].height, 600);
    assert.equal(rects[1].left, 30);
    assert.closeTo(rects[1].width, 242.5, 1e-9);
    assert.closeTo(rects[2].width, 727.5, 1e-9);
    assert.closeTo(rects[1].width + rects[2].width + rects[0].width, 1000, 1e-9);
});

test("computeChildRects - two of three collapsed", () => {
    const { rects } = computeChildRects(
        Rect,
        false,
        [{ size: 10, collapsed: true }, { size: 10 }, { size: 10, collapsed: true }],
        30
    );
    assert.equal(rects[0].height, 30);
    assert.equal(rects[1].height, 540);
    assert.equal(rects[2].height, 30);
    assert.equal(rects[2].top, 570);
});

test("computeChildRects - expanded children keep their ratios", () => {
    const { rects } = computeChildRects(Rect, true, [{ size: 10 }, { size: 20, collapsed: true }, { size: 30 }], 30);
    assert.closeTo(rects[2].width / rects[0].width, 3, 1e-9);
});

test("computeChildRects - does not mutate stored sizes and handles degenerate containers", () => {
    const children = [{ size: 10 }, { size: 20, collapsed: true }];
    computeChildRects(Rect, false, children, 30);
    assert.deepEqual(children, [{ size: 10 }, { size: 20, collapsed: true }]);
    const tiny = computeChildRects({ ...Rect, height: 20 }, false, children, 30);
    assert.equal(tiny.rects[0].height, 0);
    assert.equal(tiny.rects[1].height, 20);
});

test("computeChildRects - a collapsed flag on a non-leaf is ignored", () => {
    const { rects } = computeChildRects(
        Rect,
        true,
        [{ size: 10, collapsed: true, hasChildren: true }, { size: 10 }],
        30
    );
    assert.equal(rects[0].width, 500);
});

test("collapseNodeToggle toggles a leaf and keeps its size", () => {
    const a = newLayoutNode(FlexDirection.Row, 25, undefined, { blockId: "a" });
    const b = newLayoutNode(FlexDirection.Row, 75, undefined, { blockId: "b" });
    const treeState = newLayoutTreeState(newLayoutNode(FlexDirection.Row, undefined, [a, b]));
    const action = { type: LayoutTreeActionType.CollapseNodeToggle as const, nodeId: a.id };
    collapseNodeToggle(treeState, action);
    assert.isTrue(findNode(treeState.rootNode, a.id)!.collapsed);
    assert.equal(findNode(treeState.rootNode, a.id)!.size, 25);
    collapseNodeToggle(treeState, action);
    assert.isUndefined(findNode(treeState.rootNode, a.id)!.collapsed);
});

test("collapseNodeToggle ignores non-leaf nodes", () => {
    const a = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "a" });
    const b = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "b" });
    const treeState = newLayoutTreeState(newLayoutNode(FlexDirection.Row, undefined, [a, b]));
    collapseNodeToggle(treeState, { type: LayoutTreeActionType.CollapseNodeToggle, nodeId: treeState.rootNode.id });
    assert.isUndefined(treeState.rootNode.collapsed);
});

test("normalizeCollapsed expands the last child when every sibling is collapsed", () => {
    const a = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "a" });
    const b = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "b" });
    a.collapsed = true;
    b.collapsed = true;
    const root = newLayoutNode(FlexDirection.Row, undefined, [a, b]);
    normalizeCollapsed(root);
    assert.isTrue(a.collapsed);
    assert.isUndefined(b.collapsed);
});

test("normalizeCollapsed leaves a split with an expanded child alone and clears a lone leaf", () => {
    const a = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "a" });
    const b = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "b" });
    a.collapsed = true;
    normalizeCollapsed(newLayoutNode(FlexDirection.Row, undefined, [a, b]));
    assert.isTrue(a.collapsed);

    const lone = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "lone" });
    lone.collapsed = true;
    normalizeCollapsed(lone);
    assert.isUndefined(lone.collapsed);
});

test("normalizeCollapsed treats a nested split as expanded", () => {
    const a = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "a" });
    const c = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "c" });
    const d = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "d" });
    a.collapsed = true;
    const nested = newLayoutNode(FlexDirection.Column, undefined, [c, d]);
    normalizeCollapsed(newLayoutNode(FlexDirection.Row, undefined, [a, nested]));
    assert.isTrue(a.collapsed);
});

test("balanceNode clears collapsed when it folds a parent into its sole leaf", () => {
    const a = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "a" });
    const b = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "b" });
    const c = newLayoutNode(FlexDirection.Row, undefined, undefined, { blockId: "c" });
    c.collapsed = true;
    const inner = newLayoutNode(FlexDirection.Column, undefined, [c]);
    const root = balanceNode(newLayoutNode(FlexDirection.Row, undefined, [a, b, inner]));
    const folded = root.children!.find((child) => child.data?.blockId === "c");
    assert.isDefined(folded);
    assert.isUndefined(folded!.collapsed);
});
