// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { atom, createStore, PrimitiveAtom } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => {
    const objects = new Map<string, any>();
    const atoms = new Map<string, any>();
    const wos = {
        makeORef: (otype: string, oid: string) => `${otype}:${oid}`,
        getWaveObjectAtom: (oref: string) => atoms.get(oref),
        reloadWaveObject: async (oref: string) => objects.get(oref),
        setObjectValue: () => {},
    };
    return { objects, atoms, wos };
});

vi.mock("@/app/store/wos", () => mocks.wos);
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return { WOS: mocks.wos, getSettingsKeyAtom: () => atom(undefined) };
});
vi.mock("@/app/store/services", () => ({ BlockService: { CleanupOrphanedBlocks: async () => {} } }));
vi.mock("@/app/store/focusManager", () => ({ FocusManager: { getInstance: () => ({ requestNodeFocus: () => {} }) } }));

import { LayoutModel } from "../lib/layoutModel";
import { walkNodes } from "../lib/layoutNode";

const TabId = "tab-1";
const LayoutId = "layout-1";

function leafBlockIds(model: LayoutModel): string[] {
    const ids: string[] = [];
    walkNodes(model.treeState.rootNode, (node) => {
        if (node.data?.blockId) {
            ids.push(node.data.blockId);
        }
    });
    return ids;
}

function findLeaf(model: LayoutModel, blockId: string) {
    let found = null;
    walkNodes(model.treeState.rootNode, (node) => {
        if (node.data?.blockId === blockId) {
            found = node;
        }
    });
    return found;
}

function insert(blockId: string, actionid = `insert-${blockId}`): LayoutActionData {
    return { actiontype: "insert", actionid, blockid: blockId, focused: false, magnified: false, ephemeral: false };
}

function action(actiontype: string, blockid: string, actionid: string): LayoutActionData {
    return { actiontype, actionid, blockid, focused: false, magnified: false, ephemeral: false };
}

type Harness = {
    model: LayoutModel;
    store: ReturnType<typeof createStore>;
    layoutAtom: PrimitiveAtom<LayoutState>;
    tabAtom: PrimitiveAtom<Tab>;
    deleted: string[];
};

async function settle() {
    for (let i = 0; i < 20; i++) {
        await Promise.resolve();
    }
}

function makeHarness(opts: { blockIds: string[]; pending?: LayoutActionData[]; withContainer?: boolean }): Harness {
    const store = createStore();
    const layoutAtom = atom({
        otype: "layout",
        oid: LayoutId,
        version: 1,
        pendingbackendactions: opts.pending,
        meta: {},
    }) as unknown as PrimitiveAtom<LayoutState>;
    const tabAtom = atom({
        otype: "tab",
        oid: TabId,
        version: 1,
        name: "t",
        layoutstate: LayoutId,
        blockids: opts.blockIds,
        meta: {},
    }) as unknown as PrimitiveAtom<Tab>;
    mocks.atoms.set(`layout:${LayoutId}`, layoutAtom);
    const deleted: string[] = [];
    const model = new LayoutModel(tabAtom, store.get, store.set, undefined, undefined, async (data) => {
        deleted.push(data.blockId);
    });
    if (opts.withContainer) {
        (model.displayContainerRef as any).current = { getBoundingClientRect: () => ({ width: 1000, height: 600 }) };
    }
    return { model, store, layoutAtom, tabAtom, deleted };
}

function pushBackendActions(h: Harness, actions: LayoutActionData[]) {
    const cur = h.store.get(h.layoutAtom);
    h.store.set(h.layoutAtom, { ...cur, version: cur.version + 1, pendingbackendactions: actions });
    h.model.onBackendUpdate();
}

function setBlock(blockId: string, parentTabId: string) {
    mocks.objects.set(`block:${blockId}`, {
        otype: "block",
        oid: blockId,
        version: 1,
        parentoref: `tab:${parentTabId}`,
        meta: {},
    });
}

beforeEach(() => {
    mocks.objects.clear();
    mocks.atoms.clear();
});

describe("detach layout action", () => {
    test("removes the node without calling the delete callback, while closeNode still calls it", async () => {
        const h = makeHarness({ blockIds: ["a", "b", "c"], pending: [insert("a"), insert("b"), insert("c")] });
        await settle();
        expect(leafBlockIds(h.model).sort()).toEqual(["a", "b", "c"]);

        pushBackendActions(h, [action("detach", "b", "detach-b")]);
        await settle();
        expect(leafBlockIds(h.model).sort()).toEqual(["a", "c"]);
        expect(h.deleted).toEqual([]);

        await h.model.closeNode(findLeaf(h.model, "c").id);
        expect(leafBlockIds(h.model)).toEqual(["a"]);
        expect(h.deleted).toEqual(["c"]);
    });

    test("a magnified block can be detached and leaves nothing magnified", async () => {
        const h = makeHarness({ blockIds: ["a", "b"], pending: [insert("a"), { ...insert("b"), magnified: true }] });
        await settle();
        expect(h.model.treeState.magnifiedNodeId).toBe(findLeaf(h.model, "b").id);

        pushBackendActions(h, [action("detach", "b", "detach-b")]);
        await settle();
        expect(leafBlockIds(h.model)).toEqual(["a"]);
        expect(h.model.treeState.magnifiedNodeId).toBeUndefined();
        expect(h.deleted).toEqual([]);
    });

    test("detaching the last expanded block re-expands a collapsed sibling", async () => {
        const h = makeHarness({ blockIds: ["a", "b"], pending: [insert("a"), insert("b")], withContainer: true });
        await settle();
        findLeaf(h.model, "a").collapsed = true;
        expect(h.model.treeState.rootNode.children.map((c) => c.collapsed)).toEqual([true, undefined]);

        pushBackendActions(h, [action("detach", "b", "detach-b")]);
        await settle();
        expect(leafBlockIds(h.model)).toEqual(["a"]);
        expect(findLeaf(h.model, "a").collapsed).toBeFalsy();
    });

    test("a block that is not in the tree is ignored", async () => {
        const h = makeHarness({ blockIds: ["a"], pending: [insert("a")] });
        await settle();
        pushBackendActions(h, [action("detach", "missing", "detach-missing")]);
        await settle();
        expect(leafBlockIds(h.model)).toEqual(["a"]);
        expect(h.deleted).toEqual([]);
    });
});

describe("orphan cleanup never deletes a block that moved", () => {
    test("a cleanup queued ahead of the move's insert keeps the moved block", async () => {
        // the tab already lists the moved block, the layout node only arrives with the insert after the cleanup
        const h = makeHarness({ blockIds: ["a", "moved"], pending: [insert("a")] });
        await settle();
        setBlock("a", TabId);
        setBlock("moved", TabId);
        mocks.objects.set(`layout:${LayoutId}`, h.store.get(h.layoutAtom));

        const batch = [action("cleanuporphaned", "", "cleanup-1"), insert("moved")];
        pushBackendActions(h, batch);
        mocks.objects.set(`layout:${LayoutId}`, h.store.get(h.layoutAtom));
        await settle();

        expect(h.deleted).toEqual([]);
        expect(leafBlockIds(h.model).sort()).toEqual(["a", "moved"]);
    });

    test("a stale layout copy is re-read, and the pending insert found there protects the block", async () => {
        const h = makeHarness({ blockIds: ["a", "moved"], pending: [insert("a")] });
        await settle();
        setBlock("moved", TabId);
        // the cleanup arrives alone: the insert is only visible in the backend's current copy
        mocks.objects.set(`layout:${LayoutId}`, {
            otype: "layout",
            oid: LayoutId,
            version: 5,
            pendingbackendactions: [action("cleanuporphaned", "", "cleanup-2"), insert("moved")],
        });
        pushBackendActions(h, [action("cleanuporphaned", "", "cleanup-2")]);
        await settle();
        expect(h.deleted).toEqual([]);
    });

    test("a block whose parent is already another tab is not deleted from a stale tab copy", async () => {
        const h = makeHarness({ blockIds: ["a", "gone"], pending: [insert("a")] });
        await settle();
        setBlock("gone", "tab-2");
        mocks.objects.set(`layout:${LayoutId}`, h.store.get(h.layoutAtom));
        pushBackendActions(h, [action("cleanuporphaned", "", "cleanup-3")]);
        mocks.objects.set(`layout:${LayoutId}`, h.store.get(h.layoutAtom));
        await settle();
        expect(h.deleted).toEqual([]);
    });

    test("a block that is really orphaned is still deleted", async () => {
        const h = makeHarness({ blockIds: ["a", "orphan"], pending: [insert("a")] });
        await settle();
        setBlock("orphan", TabId);
        pushBackendActions(h, [action("cleanuporphaned", "", "cleanup-4")]);
        mocks.objects.set(`layout:${LayoutId}`, h.store.get(h.layoutAtom));
        await settle();
        expect(h.deleted).toEqual(["orphan"]);
    });
});
