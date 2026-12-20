// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { refocusNode } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { useTabModel } from "@/app/store/tab-model";
import { makeORef } from "@/app/store/wos";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useWaveEnv } from "@/app/waveenv/waveenv";
import { NodeModel } from "@/layout/index";
import { cn } from "@/util/util";
import {
    autoUpdate,
    FloatingPortal,
    offset,
    shift,
    useDismiss,
    useFloating,
    useInteractions,
} from "@floating-ui/react";
import * as jotai from "jotai";
import * as React from "react";
import { BlockEnv } from "./blockenv";

export class MoveBlockToTabModel {
    private static instance: MoveBlockToTabModel | null = null;

    openBlockIdAtom = jotai.atom<string>(null) as jotai.PrimitiveAtom<string>;

    private constructor() {}

    static getInstance(): MoveBlockToTabModel {
        if (!MoveBlockToTabModel.instance) {
            MoveBlockToTabModel.instance = new MoveBlockToTabModel();
        }
        return MoveBlockToTabModel.instance;
    }

    open(blockId: string) {
        globalStore.set(this.openBlockIdAtom, blockId);
    }

    close() {
        globalStore.set(this.openBlockIdAtom, null);
    }
}

const TabRow = React.memo(
    ({
        tabId,
        active,
        busy,
        onHover,
        onPick,
    }: {
        tabId: string;
        active: boolean;
        busy: boolean;
        onHover: () => void;
        onPick: () => void;
    }) => {
        const env = useWaveEnv<BlockEnv>();
        const tab = jotai.useAtomValue(env.wos.getWaveObjectAtom<Tab>(makeORef("tab", tabId)));
        return (
            <div
                role="option"
                aria-selected={active}
                className={cn(
                    "px-3 py-1.5 rounded text-sm truncate cursor-pointer text-secondary",
                    active && "bg-zinc-700 text-foreground",
                    busy && "opacity-60"
                )}
                onMouseEnter={onHover}
                onClick={onPick}
            >
                {tab?.name || "Tab"}
            </div>
        );
    }
);
TabRow.displayName = "TabRow";

type MoveToTabPopoverContentProps = {
    nodeModel: NodeModel;
    blockRef: React.RefObject<HTMLDivElement>;
};

const MoveToTabPopoverContent = React.memo(({ nodeModel, blockRef }: MoveToTabPopoverContentProps) => {
    const env = useWaveEnv<BlockEnv>();
    const tabModel = useTabModel();
    const model = MoveBlockToTabModel.getInstance();
    const workspace = jotai.useAtomValue(env.atoms.workspace);
    const [activeIndex, setActiveIndex] = React.useState(0);
    const [error, setError] = React.useState<string>(null);
    const [busy, setBusy] = React.useState(false);
    const listRef = React.useRef<HTMLDivElement>(null);
    const otherTabIds = (workspace?.tabids ?? []).filter((id) => id !== tabModel.tabId);

    const close = React.useCallback(() => {
        model.close();
        refocusNode(nodeModel.blockId);
    }, [model, nodeModel]);

    const { refs, floatingStyles, context } = useFloating({
        open: true,
        onOpenChange: (open) => {
            if (!open) {
                close();
            }
        },
        elements: { reference: blockRef?.current },
        placement: "bottom",
        // centered on the block's frame, which also works when the block is collapsed to a strip or rail
        middleware: [
            offset(({ rects }) => -(rects.reference.height / 2 + rects.floating.height / 2)),
            shift({ padding: 8 }),
        ],
        whileElementsMounted: autoUpdate,
    });
    const dismiss = useDismiss(context);
    const { getFloatingProps } = useInteractions([dismiss]);

    React.useEffect(() => {
        listRef.current?.focus();
        // the block can leave this tab while the popover is open, and the atom must not reopen it in the new tab
        return () => {
            if (globalStore.get(model.openBlockIdAtom) === nodeModel.blockId) {
                model.close();
            }
        };
    }, []);

    const pick = React.useCallback(
        async (tabId: string) => {
            if (busy || tabId == null) {
                return;
            }
            setBusy(true);
            setError(null);
            try {
                await env.rpc.MoveBlockCommand(TabRpcClient, { blockid: nodeModel.blockId, tabid: tabId });
                model.close();
                refocusNode(null);
            } catch (e) {
                setError(e?.message ?? String(e));
                setBusy(false);
            }
        },
        [busy, env, model, nodeModel.blockId]
    );

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            setActiveIndex((i) => Math.min(i + 1, otherTabIds.length - 1));
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            setActiveIndex((i) => Math.max(i - 1, 0));
        } else if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            pick(otherTabIds[activeIndex]);
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
        }
    };

    return (
        <FloatingPortal>
            <div
                ref={refs.setFloating}
                style={floatingStyles}
                className="z-[var(--zindex-elem-modal)] min-w-[200px] max-w-[320px] bg-zinc-800 border border-zinc-600 rounded-lg shadow-xl p-1.5 text-foreground outline-none"
                {...getFloatingProps()}
            >
                <div className="px-3 py-1 text-xs text-muted">Move to tab</div>
                <div ref={listRef} role="listbox" tabIndex={0} className="outline-none" onKeyDown={onKeyDown}>
                    {otherTabIds.map((tabId, idx) => (
                        <TabRow
                            key={tabId}
                            tabId={tabId}
                            active={idx === activeIndex}
                            busy={busy}
                            onHover={() => setActiveIndex(idx)}
                            onPick={() => pick(tabId)}
                        />
                    ))}
                    {otherTabIds.length === 0 && <div className="px-3 py-1.5 text-sm text-muted">No other tabs</div>}
                </div>
                {error != null && (
                    <div className="px-3 py-1.5 text-xs text-error leading-relaxed max-h-24 overflow-y-auto">
                        {error}
                    </div>
                )}
            </div>
        </FloatingPortal>
    );
});
MoveToTabPopoverContent.displayName = "MoveToTabPopoverContent";

type MoveToTabPopoverProps = {
    nodeModel: NodeModel;
    blockRef: React.RefObject<HTMLDivElement>;
};

export const MoveToTabPopover = React.memo(({ nodeModel, blockRef }: MoveToTabPopoverProps) => {
    const openBlockId = jotai.useAtomValue(MoveBlockToTabModel.getInstance().openBlockIdAtom);
    if (openBlockId !== nodeModel.blockId) {
        return null;
    }
    return <MoveToTabPopoverContent nodeModel={nodeModel} blockRef={blockRef} />;
});
MoveToTabPopover.displayName = "MoveToTabPopover";
