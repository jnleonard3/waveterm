// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package wcore

import (
	"context"
	"fmt"
	"log"
	"time"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/filestore"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/telemetry"
	"github.com/wavetermdev/waveterm/pkg/telemetry/telemetrydata"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

func CreateSubBlock(ctx context.Context, blockId string, blockDef *waveobj.BlockDef) (*waveobj.Block, error) {
	if blockDef == nil {
		return nil, fmt.Errorf("blockDef is nil")
	}
	if blockDef.Meta == nil || blockDef.Meta.GetString(waveobj.MetaKey_View, "") == "" {
		return nil, fmt.Errorf("no view provided for new block")
	}
	blockData, err := createSubBlockObj(ctx, blockId, blockDef)
	if err != nil {
		return nil, fmt.Errorf("error creating sub block: %w", err)
	}
	blockView := blockDef.Meta.GetString(waveobj.MetaKey_View, "")
	blockController := blockDef.Meta.GetString(waveobj.MetaKey_Controller, "")
	go recordBlockCreationTelemetry(blockView, blockController, true)
	return blockData, nil
}

func createSubBlockObj(ctx context.Context, parentBlockId string, blockDef *waveobj.BlockDef) (*waveobj.Block, error) {
	return wstore.WithTxRtn(ctx, func(tx *wstore.TxWrap) (*waveobj.Block, error) {
		parentBlock, _ := wstore.DBGet[*waveobj.Block](tx.Context(), parentBlockId)
		if parentBlock == nil {
			return nil, fmt.Errorf("parent block not found: %q", parentBlockId)
		}
		blockId := uuid.NewString()
		blockData := &waveobj.Block{
			OID:         blockId,
			ParentORef:  waveobj.MakeORef(waveobj.OType_Block, parentBlockId).String(),
			RuntimeOpts: nil,
			Meta:        blockDef.Meta,
		}
		wstore.DBInsert(tx.Context(), blockData)
		parentBlock.SubBlockIds = append(parentBlock.SubBlockIds, blockId)
		wstore.DBUpdate(tx.Context(), parentBlock)
		return blockData, nil
	})
}

func CreateBlock(ctx context.Context, tabId string, blockDef *waveobj.BlockDef, rtOpts *waveobj.RuntimeOpts) (rtnBlock *waveobj.Block, rtnErr error) {
	return CreateBlockWithTelemetry(ctx, tabId, blockDef, rtOpts, true)
}

func ValidateBlockDef(blockDef *waveobj.BlockDef) error {
	if blockDef == nil {
		return fmt.Errorf("blockDef is nil")
	}
	if blockDef.Meta == nil || blockDef.Meta.GetString(waveobj.MetaKey_View, "") == "" {
		return fmt.Errorf("no view provided for new block")
	}
	if blockDef.Files != nil {
		for fileName, fileDef := range blockDef.Files {
			if fileName == "" {
				return fmt.Errorf("block file name cannot be empty")
			}
			if fileDef == nil {
				return fmt.Errorf("block file %q is nil", fileName)
			}
		}
	}
	return nil
}

func CreateBlockWithTelemetry(ctx context.Context, tabId string, blockDef *waveobj.BlockDef, rtOpts *waveobj.RuntimeOpts, recordTelemetry bool) (rtnBlock *waveobj.Block, rtnErr error) {
	var blockCreated bool
	var newBlockOID string
	defer func() {
		if rtnErr == nil {
			return
		}
		// if there was an error, and we created the block, clean it up since the function failed
		if blockCreated && newBlockOID != "" {
			deleteBlockObj(ctx, newBlockOID)
			filestore.WFS.DeleteZone(ctx, newBlockOID)
		}
	}()
	if err := ValidateBlockDef(blockDef); err != nil {
		return nil, err
	}
	blockData, err := createBlockObj(ctx, tabId, blockDef, rtOpts)
	if err != nil {
		return nil, fmt.Errorf("error creating block: %w", err)
	}
	blockCreated = true
	newBlockOID = blockData.OID
	// upload the files if present
	if len(blockDef.Files) > 0 {
		for fileName, fileDef := range blockDef.Files {
			err := filestore.WFS.MakeFile(ctx, newBlockOID, fileName, fileDef.Meta, wshrpc.FileOpts{})
			if err != nil {
				return nil, fmt.Errorf("error making blockfile %q: %w", fileName, err)
			}
			err = filestore.WFS.WriteFile(ctx, newBlockOID, fileName, []byte(fileDef.Content))
			if err != nil {
				return nil, fmt.Errorf("error writing blockfile %q: %w", fileName, err)
			}
		}
	}
	if recordTelemetry {
		blockView := blockDef.Meta.GetString(waveobj.MetaKey_View, "")
		blockController := blockDef.Meta.GetString(waveobj.MetaKey_Controller, "")
		go recordBlockCreationTelemetry(blockView, blockController, false)
	}
	return blockData, nil
}

func recordBlockCreationTelemetry(blockView string, blockController string, subBlock bool) {
	defer func() {
		panichandler.PanicHandler("CreateBlock:telemetry", recover())
	}()
	if blockView == "" {
		return
	}
	tctx, cancelFn := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancelFn()
	telemetry.UpdateActivity(tctx, wshrpc.ActivityUpdate{
		Renderers: map[string]int{blockView: 1},
	})
	telemetry.RecordTEvent(tctx, &telemetrydata.TEvent{
		Event: "action:createblock",
		Props: telemetrydata.TEventProps{
			BlockView:       blockView,
			BlockController: blockController,
			BlockSubBlock:   subBlock,
		},
	})
}

func createBlockObj(ctx context.Context, tabId string, blockDef *waveobj.BlockDef, rtOpts *waveobj.RuntimeOpts) (*waveobj.Block, error) {
	return wstore.WithTxRtn(ctx, func(tx *wstore.TxWrap) (*waveobj.Block, error) {
		tab, _ := wstore.DBGet[*waveobj.Tab](tx.Context(), tabId)
		if tab == nil {
			return nil, fmt.Errorf("tab not found: %q", tabId)
		}
		blockId := uuid.NewString()
		blockData := &waveobj.Block{
			OID:         blockId,
			ParentORef:  waveobj.MakeORef(waveobj.OType_Tab, tabId).String(),
			RuntimeOpts: rtOpts,
			Meta:        blockDef.Meta,
		}
		wstore.DBInsert(tx.Context(), blockData)
		tab.BlockIds = append(tab.BlockIds, blockId)
		wstore.DBUpdate(tx.Context(), tab)
		return blockData, nil
	})
}

// Must delete all blocks individually first.
// Also deletes LayoutState.
// recursive: if true, will recursively close parent tab, window, workspace, if they are empty.
// Returns new active tab id, error.
func DeleteBlock(ctx context.Context, blockId string, recursive bool) error {
	block, err := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if err != nil {
		return fmt.Errorf("error getting block: %w", err)
	}
	if block == nil {
		return nil
	}
	if len(block.SubBlockIds) > 0 {
		for _, subBlockId := range block.SubBlockIds {
			err := DeleteBlock(ctx, subBlockId, recursive)
			if err != nil {
				return fmt.Errorf("error deleting subblock %s: %w", subBlockId, err)
			}
		}
	}
	parentBlockCount, err := deleteBlockObj(ctx, blockId)
	if err != nil {
		return fmt.Errorf("error deleting block: %w", err)
	}
	log.Printf("DeleteBlock: parentBlockCount: %d", parentBlockCount)
	parentORef := waveobj.ParseORefNoErr(block.ParentORef)

	if recursive && parentORef.OType == waveobj.OType_Tab && parentBlockCount == 0 {
		// if parent tab has no blocks, delete the tab
		log.Printf("DeleteBlock: parent tab has no blocks, deleting tab %s", parentORef.OID)
		parentWorkspaceId, err := wstore.DBFindWorkspaceForTabId(ctx, parentORef.OID)
		if err != nil {
			return fmt.Errorf("error finding workspace for tab to delete %s: %w", parentORef.OID, err)
		}
		newActiveTabId, err := DeleteTab(ctx, parentWorkspaceId, parentORef.OID, true)
		if err != nil {
			return fmt.Errorf("error deleting tab %s: %w", parentORef.OID, err)
		}
		SendActiveTabUpdate(ctx, parentWorkspaceId, newActiveTabId)
	}
	sendBlockCloseEvent(blockId)
	return nil
}

// returns the updated block count for the parent object
func deleteBlockObj(ctx context.Context, blockId string) (int, error) {
	return wstore.WithTxRtn(ctx, func(tx *wstore.TxWrap) (int, error) {
		block, err := wstore.DBGet[*waveobj.Block](tx.Context(), blockId)
		if err != nil {
			return -1, fmt.Errorf("error getting block: %w", err)
		}
		if block == nil {
			return -1, fmt.Errorf("block not found: %q", blockId)
		}
		if len(block.SubBlockIds) > 0 {
			return -1, fmt.Errorf("block has subblocks, must delete subblocks first")
		}
		parentORef := waveobj.ParseORefNoErr(block.ParentORef)
		parentBlockCount := -1
		if parentORef != nil {
			if parentORef.OType == waveobj.OType_Tab {
				tab, _ := wstore.DBGet[*waveobj.Tab](tx.Context(), parentORef.OID)
				if tab != nil {
					tab.BlockIds = utilfn.RemoveElemFromSlice(tab.BlockIds, blockId)
					wstore.DBUpdate(tx.Context(), tab)
					parentBlockCount = len(tab.BlockIds)
				}
			} else if parentORef.OType == waveobj.OType_Block {
				parentBlock, _ := wstore.DBGet[*waveobj.Block](tx.Context(), parentORef.OID)
				if parentBlock != nil {
					parentBlock.SubBlockIds = utilfn.RemoveElemFromSlice(parentBlock.SubBlockIds, blockId)
					wstore.DBUpdate(tx.Context(), parentBlock)
					parentBlockCount = len(parentBlock.SubBlockIds)
				}
			}
		}
		wstore.DBDelete(tx.Context(), waveobj.OType_Block, blockId)

		// Clean up block runtime info
		blockORef := waveobj.MakeORef(waveobj.OType_Block, blockId)
		wstore.DeleteRTInfo(blockORef)

		return parentBlockCount, nil
	})
}

func sendBlockCloseEvent(blockId string) {
	waveEvent := wps.WaveEvent{
		Event: wps.Event_BlockClose,
		Scopes: []string{
			waveobj.MakeORef(waveobj.OType_Block, blockId).String(),
		},
		Data: blockId,
	}
	wps.Broker.Publish(waveEvent)
}

type MoveBlockResult struct {
	WorkspaceId   string
	SourceTabId   string
	DestTabId     string
	SourceRemoved bool
	// set when the workspace's active tab changed, so the caller can tell electron
	NewActiveTabId string
	// ordered for publishing, see orderMoveBlockUpdates
	Updates waveobj.UpdatesRtnType
}

// MoveBlockToTab re-parents a top-level block into another tab of the same workspace without touching
// its controller or publishing a block close event. ParentORef, both BlockIds lists and both layout
// states change in one transaction. The source tab is removed if the block was its last one.
func MoveBlockToTab(ctx context.Context, blockId string, destTabId string, activateDest bool) (*MoveBlockResult, error) {
	if blockId == "" {
		return nil, fmt.Errorf("blockid is required")
	}
	if destTabId == "" {
		return nil, fmt.Errorf("tabid is required")
	}
	ctx = waveobj.ContextWithUpdates(ctx)
	result, err := wstore.WithTxRtn(ctx, func(tx *wstore.TxWrap) (*MoveBlockResult, error) {
		return moveBlockToTabTx(tx.Context(), blockId, destTabId, activateDest)
	})
	if err != nil {
		return nil, err
	}
	result.Updates = orderMoveBlockUpdates(ctx, blockId, result)
	return result, nil
}

func moveBlockToTabTx(ctx context.Context, blockId string, destTabId string, activateDest bool) (*MoveBlockResult, error) {
	block, _ := wstore.DBGet[*waveobj.Block](ctx, blockId)
	if block == nil {
		return nil, fmt.Errorf("block not found: %q", blockId)
	}
	parentORef := waveobj.ParseORefNoErr(block.ParentORef)
	if parentORef == nil || parentORef.OType != waveobj.OType_Tab {
		return nil, fmt.Errorf("block %s is a sub-block and cannot be moved to another tab", blockId)
	}
	srcTabId := parentORef.OID
	if srcTabId == destTabId {
		return nil, fmt.Errorf("block is already in tab %s", destTabId)
	}
	srcTab, _ := wstore.DBGet[*waveobj.Tab](ctx, srcTabId)
	if srcTab == nil {
		return nil, fmt.Errorf("source tab not found: %q", srcTabId)
	}
	destTab, _ := wstore.DBGet[*waveobj.Tab](ctx, destTabId)
	if destTab == nil {
		return nil, fmt.Errorf("tab not found: %q", destTabId)
	}
	srcWorkspaceId, err := wstore.DBFindWorkspaceForTabId(ctx, srcTabId)
	if err != nil {
		return nil, fmt.Errorf("error finding workspace for source tab: %w", err)
	}
	destWorkspaceId, err := wstore.DBFindWorkspaceForTabId(ctx, destTabId)
	if err != nil {
		return nil, fmt.Errorf("error finding workspace for tab: %w", err)
	}
	if srcWorkspaceId == "" || srcWorkspaceId != destWorkspaceId {
		return nil, fmt.Errorf("tab %s is not in the same workspace as the block", destTabId)
	}

	block.ParentORef = waveobj.MakeORef(waveobj.OType_Tab, destTabId).String()
	if err := wstore.DBUpdate(ctx, block); err != nil {
		return nil, fmt.Errorf("error updating block: %w", err)
	}
	srcBlockIds := make([]string, 0, len(srcTab.BlockIds))
	for _, id := range srcTab.BlockIds {
		if id != blockId {
			srcBlockIds = append(srcBlockIds, id)
		}
	}
	srcTab.BlockIds = srcBlockIds
	if err := wstore.DBUpdate(ctx, srcTab); err != nil {
		return nil, fmt.Errorf("error updating source tab: %w", err)
	}
	if utilfn.FindStringInSlice(destTab.BlockIds, blockId) == -1 {
		destTab.BlockIds = append(destTab.BlockIds, blockId)
	}
	if err := wstore.DBUpdate(ctx, destTab); err != nil {
		return nil, fmt.Errorf("error updating tab: %w", err)
	}

	err = queueLayoutActionDroppingTypes(ctx, destTab.LayoutState, []string{LayoutActionDataType_CleanupOrphaned}, waveobj.LayoutActionData{
		ActionType: LayoutActionDataType_Insert,
		BlockId:    blockId,
		Focused:    true,
	})
	if err != nil {
		return nil, fmt.Errorf("error queuing layout action for tab: %w", err)
	}

	result := &MoveBlockResult{
		WorkspaceId:   srcWorkspaceId,
		SourceTabId:   srcTabId,
		DestTabId:     destTabId,
		SourceRemoved: len(srcTab.BlockIds) == 0,
	}
	if !result.SourceRemoved {
		err = QueueLayoutAction(ctx, srcTab.LayoutState, waveobj.LayoutActionData{
			ActionType: LayoutActionDataType_Detach,
			BlockId:    blockId,
		})
		if err != nil {
			return nil, fmt.Errorf("error queuing layout action for source tab: %w", err)
		}
	}
	if activateDest || result.SourceRemoved {
		if err := SetActiveTab(ctx, srcWorkspaceId, destTabId); err != nil {
			return nil, fmt.Errorf("error activating tab: %w", err)
		}
		result.NewActiveTabId = destTabId
	}
	if result.SourceRemoved {
		// the block has already left the source tab, so DeleteTab has no block to delete.
		// not recursive: the destination tab keeps the workspace and window alive.
		if _, err := DeleteTab(ctx, srcWorkspaceId, srcTabId, false); err != nil {
			return nil, fmt.Errorf("error removing emptied tab: %w", err)
		}
	}
	return result, nil
}

// The order is what keeps a frontend that already has these objects loaded from deleting the block:
//   - the block first, so its parent is already the new tab when anything else looks at it
//   - the destination layout (holding the insert) before the destination tab (listing the block),
//     otherwise a "cleanuporphaned" there would see a listed block with no layout node
//   - the source tab (block removed) before the source layout (holding the detach),
//     otherwise a "cleanuporphaned" there would still see the block listed after the detach removed its node
func orderMoveBlockUpdates(ctx context.Context, blockId string, result *MoveBlockResult) waveobj.UpdatesRtnType {
	destTab, _ := wstore.DBGet[*waveobj.Tab](ctx, result.DestTabId)
	orefs := []waveobj.ORef{waveobj.MakeORef(waveobj.OType_Block, blockId)}
	if destTab != nil {
		orefs = append(orefs, waveobj.MakeORef(waveobj.OType_LayoutState, destTab.LayoutState))
	}
	orefs = append(orefs,
		waveobj.MakeORef(waveobj.OType_Tab, result.DestTabId),
		waveobj.MakeORef(waveobj.OType_Workspace, result.WorkspaceId),
		waveobj.MakeORef(waveobj.OType_Tab, result.SourceTabId),
	)
	all := waveobj.ContextGetUpdates(ctx)
	rtn := make(waveobj.UpdatesRtnType, 0, len(all))
	seen := make(map[waveobj.ORef]bool)
	for _, oref := range orefs {
		if update, ok := all[oref]; ok {
			rtn = append(rtn, update)
			seen[oref] = true
		}
	}
	for oref, update := range all {
		if !seen[oref] {
			rtn = append(rtn, update)
		}
	}
	return rtn
}
