// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { CSSProperties } from "react";
import { XYCoord } from "react-dnd";
import { DropDirection, FlexDirection, NavigateDirection } from "./types";

/**
 * Whether a backend layout action that has not been persisted away yet still brings a block into the tree.
 * A block with such an action is about to get a node, so it is not an orphan even though it has none yet.
 */
export function isBlockReferencedByPendingAction(actions: LayoutActionData[], blockId: string): boolean {
    if (actions == null) {
        return false;
    }
    return actions.some(
        (action) => action.blockid === blockId && action.actiontype !== "delete" && action.actiontype !== "detach"
    );
}

export function reverseFlexDirection(flexDirection: FlexDirection): FlexDirection {
    return flexDirection === FlexDirection.Row ? FlexDirection.Column : FlexDirection.Row;
}

export function determineDropDirection(dimensions?: Dimensions, offset?: XYCoord | null): DropDirection | undefined {
    // console.log("determineDropDirection", dimensions, offset);
    if (!offset || !dimensions) return undefined;
    const { width, height, left, top } = dimensions;
    let { x, y } = offset;
    x -= left;
    y -= top;

    // Lies outside of the box
    if (y < 0 || y > height || x < 0 || x > width) return undefined;

    // Determines if a drop point falls within the center fifth of the box, meaning we should return Center.
    const centerX1 = (2 * width) / 5;
    const centerX2 = (3 * width) / 5;
    const centerY1 = (2 * height) / 5;
    const centerY2 = (3 * height) / 5;

    if (x > centerX1 && x < centerX2 && y > centerY1 && y < centerY2) return DropDirection.Center;

    const diagonal1 = y * width - x * height;
    const diagonal2 = y * width + x * height - height * width;

    // Lies on diagonal
    if (diagonal1 == 0 || diagonal2 == 0) return undefined;

    let code = 0;

    if (diagonal2 > 0) {
        code += 1;
    }

    if (diagonal1 > 0) {
        code += 2;
        code = 5 - code;
    }

    // Determines whether a drop is close to an edge of the box, meaning drop direction should be OuterX, instead of X
    const xOuter1 = width / 5;
    const xOuter2 = width - width / 5;
    const yOuter1 = height / 5;
    const yOuter2 = height - height / 5;

    if (y < yOuter1 || y > yOuter2 || x < xOuter1 || x > xOuter2) {
        code += 4;
    }

    return code;
}

export function setTransform(
    { top, left, width, height }: Dimensions,
    setSize = true,
    roundVals = true,
    zIndex?: number | string
): CSSProperties {
    // Replace unitless items with px
    const topRounded = roundVals ? Math.floor(top) : top;
    const leftRounded = roundVals ? Math.floor(left) : left;
    const widthRounded = roundVals ? Math.ceil(width) : width;
    const heightRounded = roundVals ? Math.ceil(height) : height;
    const translate = `translate3d(${leftRounded}px,${topRounded}px, 0)`;
    return {
        top: 0,
        left: 0,
        transform: translate,
        width: setSize ? `${widthRounded}px` : undefined,
        height: setSize ? `${heightRounded}px` : undefined,
        position: "absolute",
        zIndex: zIndex,
    };
}

export function getCenter(dimensions: Dimensions): Point {
    return {
        x: dimensions.left + dimensions.width / 2,
        y: dimensions.top + dimensions.height / 2,
    };
}

export function navigateDirectionToOffset(direction: NavigateDirection): Point {
    switch (direction) {
        case NavigateDirection.Up:
            return { x: 0, y: -1 };
        case NavigateDirection.Down:
            return { x: 0, y: 1 };
        case NavigateDirection.Left:
            return { x: -1, y: 0 };
        case NavigateDirection.Right:
            return { x: 1, y: 0 };
    }
}

export type ChildRectInput = { size: number; collapsed?: boolean; hasChildren?: boolean };

export type ChildRectsResult = {
    rects: Dimensions[];
    pixelToSizeRatio: number;
};

/**
 * Lays out the children of a node along its direction. A collapsed leaf gets exactly collapsedPx; the remaining
 * pixels are shared by the other children in proportion to their stored size. Stored sizes are never modified.
 * @param nodeRect The rect of the parent node.
 * @param isRow Whether the parent lays its children out left to right.
 * @param children The sizes of the children, in order.
 * @param collapsedPx The pixels given to each collapsed leaf along the parent's direction.
 * @returns A rect per child, and the size-units-per-pixel ratio of the expanded children.
 */
export function computeChildRects(
    nodeRect: Dimensions,
    isRow: boolean,
    children: ChildRectInput[],
    collapsedPx: number
): ChildRectsResult {
    const isCollapsed = (child: ChildRectInput) => child.collapsed === true && !child.hasChildren;
    const nodePixels = isRow ? nodeRect.width : nodeRect.height;
    const numCollapsed = children.filter(isCollapsed).length;
    const expandedPixels = Math.max(0, nodePixels - numCollapsed * collapsedPx);
    const expandedSize = children.reduce((acc, child) => (isCollapsed(child) ? acc : acc + child.size), 0);
    const pixelToSizeRatio = expandedSize / expandedPixels;

    const rects: Dimensions[] = [];
    let offset = isRow ? nodeRect.left : nodeRect.top;
    for (const child of children) {
        let childPixels: number;
        if (isCollapsed(child)) {
            childPixels = Math.min(collapsedPx, nodePixels);
        } else if (expandedPixels === 0 || expandedSize === 0) {
            childPixels = 0;
        } else {
            childPixels = child.size / pixelToSizeRatio;
        }
        rects.push({
            top: isRow ? nodeRect.top : offset,
            left: isRow ? offset : nodeRect.left,
            width: isRow ? childPixels : nodeRect.width,
            height: isRow ? nodeRect.height : childPixels,
        });
        offset += childPixels;
    }
    return { rects, pixelToSizeRatio };
}
