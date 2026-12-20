// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import * as jotai from "jotai";
import { describe, expect, it, vi } from "vitest";
import { TermViewModel } from "./term-model";

const mocks = vi.hoisted(() => ({ meta: {} as MetaType }));

vi.mock("@/app/view/term/term", () => ({ TermClaudeIcon: null, TerminalView: null }));
vi.mock("./termwrap", () => ({ TermWrap: class {}, WebGLSupported: false }));
vi.mock("@/app/view/term/term-wsh", () => ({ TermWshClient: class {} }));
vi.mock("@/app/view/vdom/vdom-model", () => ({ VDomModel: class {} }));
vi.mock("@/app/aipanel/waveai-model", () => ({ WaveAIModel: class {} }));
vi.mock("@/app/workspace/workspace-layout-model", () => ({ WorkspaceLayoutModel: class {} }));
vi.mock("@/app/store/keymodel", () => ({ appHandleKeyDown: () => false }));
vi.mock("@/app/store/modalmodel", () => ({ modalsModel: {} }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { BlockJobStatusCommand: async () => null } }));
vi.mock("@/app/store/wshrouter", () => ({ makeFeBlockRouteId: (blockId: string) => blockId }));
vi.mock("@/app/store/wshrpcutil", () => ({ DefaultRouter: { registerRoute: () => {} }, TabRpcClient: null }));
vi.mock("@/store/services", () => ({ BlockService: { GetControllerStatus: async () => null } }));
vi.mock("@/store/global", async () => {
    const { atom, createStore } = await import("jotai");
    const nullAtom = atom(null);
    return {
        atoms: {},
        globalStore: createStore(),
        getBlockMetaKeyAtom: (_blockId: string, key: string) => atom(() => mocks.meta[key]),
        getBlockTermDurableAtom: () => nullAtom,
        getConnStatusAtom: () => nullAtom,
        getOverrideConfigAtom: () => nullAtom,
        getSettingsKeyAtom: () => nullAtom,
        useBlockAtom: (_blockId: string, _name: string, makeFn: () => jotai.Atom<unknown>) => makeFn(),
        WOS: {
            getWaveObjectAtom: () => atom(() => ({ meta: mocks.meta })),
            makeORef: (otype: string, oid: string) => `${otype}:${oid}`,
        },
    };
});

type HeaderState = { exitcode?: number; restarting?: boolean; multiinput?: boolean };

function getHeaderLabels(meta: MetaType, state: HeaderState): string[] {
    mocks.meta = meta;
    const store = jotai.createStore();
    const model = new TermViewModel({
        blockId: "term-block",
        nodeModel: {},
        tabModel: { isTermMultiInput: jotai.atom(state.multiinput ?? false) },
        waveEnv: null,
    } as any);
    if (state.exitcode != null) {
        store.set(model.shellProcFullStatus, {
            shellprocstatus: "done",
            shellprocexitcode: state.exitcode,
        } as BlockControllerRuntimeStatus);
    }
    store.set(model.isRestarting, state.restarting ?? false);
    return store.get(model.viewText).map((elem: any) => elem.text ?? elem.title);
}

const CmdMeta: MetaType = { view: "term", controller: "cmd", cmd: "sh", "cmd:args": ["build.sh"] };
const ShellMeta: MetaType = { view: "term", controller: "shell" };
const CustomText: MetaType = { "frame:text": "nightly" };
const EmptyText: MetaType = { "frame:text": "" };

describe("TermViewModel header text", () => {
    it.each<[string, MetaType, HeaderState, string[]]>([
        ["command text and exit code", CmdMeta, { exitcode: 2 }, ["sh build.sh", "Exit Code: 2"]],
        ["custom text and exit code", { ...CmdMeta, ...CustomText }, { exitcode: 2 }, ["nightly", "Exit Code: 2"]],
        [
            "custom text and restart",
            { ...CmdMeta, ...CustomText },
            { restarting: true },
            ["nightly", "Restarting Command"],
        ],
        ["empty text and exit code", { ...CmdMeta, ...EmptyText }, { exitcode: 2 }, ["Exit Code: 2"]],
        ["shell with multi input", ShellMeta, { multiinput: true }, ["Multi Input ON"]],
        [
            "custom text in a shell",
            { ...ShellMeta, ...CustomText },
            { multiinput: true },
            ["nightly", "Multi Input ON"],
        ],
        [
            "custom text with a Wave App available",
            { ...CmdMeta, ...CustomText, "term:vdomblockid": "vdom-block" },
            { exitcode: 0 },
            ["Switch to Wave App", "nightly", "Command Exited Successfully"],
        ],
        [
            "custom text while a Wave App is showing",
            { ...CmdMeta, ...CustomText, "term:mode": "vdom" },
            {},
            ["Switch back to Terminal", "nightly"],
        ],
    ])("shows %s", (_name, meta, state, expected) => {
        expect(getHeaderLabels(meta, state)).toEqual(expected);
    });
});
