// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package wcore

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/filestore"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

var testDBOnce sync.Once

func initTestDBs(t *testing.T) {
	t.Helper()
	var initErr error
	testDBOnce.Do(func() {
		dir, err := os.MkdirTemp("", "wcore-move-test-")
		if err != nil {
			initErr = err
			return
		}
		wavebase.DataHome_VarCache = dir
		if initErr = os.MkdirAll(filepath.Join(dir, wavebase.WaveDBDir), 0700); initErr != nil {
			return
		}
		if initErr = wstore.InitWStore(); initErr != nil {
			return
		}
		initErr = filestore.InitFilestore()
	})
	if initErr != nil {
		t.Fatalf("cannot init test dbs: %v", initErr)
	}
}

type moveTestEnv struct {
	ctx         context.Context
	workspaceId string
	tabIds      []string
	layoutIds   []string
	// blocks[i] are the block ids placed in tabIds[i]
	blocks [][]string
}

func (e *moveTestEnv) tab(t *testing.T, idx int) *waveobj.Tab {
	t.Helper()
	tab, err := wstore.DBMustGet[*waveobj.Tab](e.ctx, e.tabIds[idx])
	if err != nil {
		t.Fatalf("get tab %d: %v", idx, err)
	}
	return tab
}

func (e *moveTestEnv) layout(t *testing.T, idx int) *waveobj.LayoutState {
	t.Helper()
	layout, err := wstore.DBMustGet[*waveobj.LayoutState](e.ctx, e.layoutIds[idx])
	if err != nil {
		t.Fatalf("get layout %d: %v", idx, err)
	}
	return layout
}

func (e *moveTestEnv) workspace(t *testing.T) *waveobj.Workspace {
	t.Helper()
	ws, err := wstore.DBMustGet[*waveobj.Workspace](e.ctx, e.workspaceId)
	if err != nil {
		t.Fatalf("get workspace: %v", err)
	}
	return ws
}

func (e *moveTestEnv) block(t *testing.T, blockId string) *waveobj.Block {
	t.Helper()
	block, err := wstore.DBGet[*waveobj.Block](e.ctx, blockId)
	if err != nil {
		t.Fatalf("get block: %v", err)
	}
	return block
}

// makeMoveTestEnv inserts a workspace whose tab i holds blockCounts[i] blocks. Tab 0 is active.
func makeMoveTestEnv(t *testing.T, blockCounts ...int) *moveTestEnv {
	t.Helper()
	initTestDBs(t)
	ctx := context.Background()
	env := &moveTestEnv{ctx: ctx, workspaceId: uuid.NewString()}
	for _, count := range blockCounts {
		tabId := uuid.NewString()
		layoutId := uuid.NewString()
		var blockIds []string
		for i := 0; i < count; i++ {
			blockId := uuid.NewString()
			blockIds = append(blockIds, blockId)
			err := wstore.DBInsert(ctx, &waveobj.Block{
				OID:        blockId,
				ParentORef: waveobj.MakeORef(waveobj.OType_Tab, tabId).String(),
				Meta:       waveobj.MetaMapType{waveobj.MetaKey_View: "term"},
			})
			if err != nil {
				t.Fatalf("insert block: %v", err)
			}
		}
		if err := wstore.DBInsert(ctx, &waveobj.LayoutState{OID: layoutId}); err != nil {
			t.Fatalf("insert layout: %v", err)
		}
		if err := wstore.DBInsert(ctx, &waveobj.Tab{OID: tabId, Name: "t", LayoutState: layoutId, BlockIds: blockIds}); err != nil {
			t.Fatalf("insert tab: %v", err)
		}
		env.tabIds = append(env.tabIds, tabId)
		env.layoutIds = append(env.layoutIds, layoutId)
		env.blocks = append(env.blocks, blockIds)
	}
	err := wstore.DBInsert(ctx, &waveobj.Workspace{OID: env.workspaceId, TabIds: env.tabIds, ActiveTabId: env.tabIds[0]})
	if err != nil {
		t.Fatalf("insert workspace: %v", err)
	}
	return env
}

type captureClient struct {
	lock   sync.Mutex
	events []wps.WaveEvent
}

func (c *captureClient) SendEvent(routeId string, event wps.WaveEvent) {
	c.lock.Lock()
	defer c.lock.Unlock()
	c.events = append(c.events, event)
}

func (c *captureClient) eventNames() []string {
	c.lock.Lock()
	defer c.lock.Unlock()
	var names []string
	for _, event := range c.events {
		names = append(names, event.Event)
	}
	return names
}

func pendingTypes(layout *waveobj.LayoutState) []string {
	if layout.PendingBackendActions == nil {
		return nil
	}
	var types []string
	for _, action := range *layout.PendingBackendActions {
		types = append(types, action.ActionType)
	}
	return types
}

func TestMoveBlockToTabUpdatesEveryRecord(t *testing.T) {
	env := makeMoveTestEnv(t, 2, 1, 0)
	moving := env.blocks[0][0]
	staying := env.blocks[0][1]
	existingDest := env.blocks[1][0]

	result, err := MoveBlockToTab(env.ctx, moving, env.tabIds[1], false)
	if err != nil {
		t.Fatalf("move failed: %v", err)
	}

	if got := env.block(t, moving).ParentORef; got != waveobj.MakeORef(waveobj.OType_Tab, env.tabIds[1]).String() {
		t.Fatalf("parentoref = %q", got)
	}
	if got := env.tab(t, 0).BlockIds; !reflect.DeepEqual(got, []string{staying}) {
		t.Fatalf("source blockids = %v", got)
	}
	if got := env.tab(t, 1).BlockIds; !reflect.DeepEqual(got, []string{existingDest, moving}) {
		t.Fatalf("dest blockids = %v", got)
	}
	destActions := *env.layout(t, 1).PendingBackendActions
	if len(destActions) != 1 || destActions[0].ActionType != LayoutActionDataType_Insert || destActions[0].BlockId != moving ||
		!destActions[0].Focused || destActions[0].Magnified || destActions[0].Ephemeral || destActions[0].ActionId == "" {
		t.Fatalf("dest actions = %+v", destActions)
	}
	srcActions := *env.layout(t, 0).PendingBackendActions
	if len(srcActions) != 1 || srcActions[0].ActionType != LayoutActionDataType_Detach || srcActions[0].BlockId != moving {
		t.Fatalf("source actions = %+v", srcActions)
	}
	if got := env.workspace(t); got.ActiveTabId != env.tabIds[0] || !reflect.DeepEqual(got.TabIds, env.tabIds) {
		t.Fatalf("workspace changed: active=%s tabs=%v", got.ActiveTabId, got.TabIds)
	}
	if result.SourceRemoved || result.NewActiveTabId != "" {
		t.Fatalf("unexpected result %+v", result)
	}
}

func TestMoveBlockToTabPublishesNothingAndSendsNoCloseEvent(t *testing.T) {
	env := makeMoveTestEnv(t, 2, 1)
	client := &captureClient{}
	wps.Broker.SetClient(client)
	defer wps.Broker.SetClient(nil)
	wps.Broker.Subscribe("test-route", wps.SubscriptionRequest{Event: wps.Event_BlockClose, AllScopes: true})
	defer wps.Broker.Unsubscribe("test-route", wps.Event_BlockClose)

	// sanity check on the harness: a real close does reach the capture client
	closing := env.blocks[0][1]
	if err := DeleteBlock(env.ctx, closing, false); err != nil {
		t.Fatalf("delete failed: %v", err)
	}
	if got := client.eventNames(); !reflect.DeepEqual(got, []string{wps.Event_BlockClose}) {
		t.Fatalf("harness did not capture the close event: %v", got)
	}

	if _, err := MoveBlockToTab(env.ctx, env.blocks[0][0], env.tabIds[1], true); err != nil {
		t.Fatalf("move failed: %v", err)
	}
	if got := client.eventNames(); len(got) != 1 {
		t.Fatalf("move published events: %v", got)
	}
	if env.block(t, env.blocks[0][0]) == nil {
		t.Fatalf("moved block was deleted")
	}
}

func TestMoveBlockToTabUpdateOrder(t *testing.T) {
	env := makeMoveTestEnv(t, 2, 1)
	moving := env.blocks[0][0]
	result, err := MoveBlockToTab(env.ctx, moving, env.tabIds[1], false)
	if err != nil {
		t.Fatalf("move failed: %v", err)
	}
	index := map[string]int{}
	for i, update := range result.Updates {
		index[update.OType+":"+update.OID] = i
	}
	pos := func(otype string, oid string) int {
		i, ok := index[otype+":"+oid]
		if !ok {
			t.Fatalf("no update for %s:%s in %v", otype, oid, index)
		}
		return i
	}
	block := pos(waveobj.OType_Block, moving)
	destLayout := pos(waveobj.OType_LayoutState, env.layoutIds[1])
	destTab := pos(waveobj.OType_Tab, env.tabIds[1])
	srcTab := pos(waveobj.OType_Tab, env.tabIds[0])
	srcLayout := pos(waveobj.OType_LayoutState, env.layoutIds[0])
	if !(block < destLayout && destLayout < destTab) {
		t.Fatalf("want block < dest layout < dest tab, got %d %d %d", block, destLayout, destTab)
	}
	if !(block < srcTab && srcTab < srcLayout) {
		t.Fatalf("want block < source tab < source layout, got %d %d %d", block, srcTab, srcLayout)
	}
}

func TestMoveBlockToTabDropsPendingCleanupInDestinationOnly(t *testing.T) {
	env := makeMoveTestEnv(t, 2, 1)
	moving := env.blocks[0][0]
	otherInsert := waveobj.LayoutActionData{ActionType: LayoutActionDataType_Insert, BlockId: env.blocks[1][0]}
	cleanup := waveobj.LayoutActionData{ActionType: LayoutActionDataType_CleanupOrphaned}
	if err := QueueLayoutAction(env.ctx, env.layoutIds[1], otherInsert, cleanup); err != nil {
		t.Fatal(err)
	}
	if err := QueueLayoutAction(env.ctx, env.layoutIds[0], cleanup); err != nil {
		t.Fatal(err)
	}

	if _, err := MoveBlockToTab(env.ctx, moving, env.tabIds[1], false); err != nil {
		t.Fatalf("move failed: %v", err)
	}

	// a cleanup ahead of the insert would find the moved block listed in the tab without a layout node
	destTypes := pendingTypes(env.layout(t, 1))
	if !reflect.DeepEqual(destTypes, []string{LayoutActionDataType_Insert, LayoutActionDataType_Insert}) {
		t.Fatalf("dest pending = %v", destTypes)
	}
	last := *env.layout(t, 1).PendingBackendActions
	if last[len(last)-1].BlockId != moving {
		t.Fatalf("the move's insert must be last, got %+v", last)
	}
	// the source cleanup only scans the source tab, which no longer lists the block
	if got := pendingTypes(env.layout(t, 0)); !reflect.DeepEqual(got, []string{LayoutActionDataType_CleanupOrphaned, LayoutActionDataType_Detach}) {
		t.Fatalf("source pending = %v", got)
	}
}

func TestMoveBlockToTabRemovesEmptiedSourceAndActivatesDestination(t *testing.T) {
	env := makeMoveTestEnv(t, 1, 1, 1)
	moving := env.blocks[0][0]

	result, err := MoveBlockToTab(env.ctx, moving, env.tabIds[2], false)
	if err != nil {
		t.Fatalf("move failed: %v", err)
	}
	if !result.SourceRemoved || result.NewActiveTabId != env.tabIds[2] {
		t.Fatalf("unexpected result %+v", result)
	}
	if tab, _ := wstore.DBGet[*waveobj.Tab](env.ctx, env.tabIds[0]); tab != nil {
		t.Fatalf("source tab still exists")
	}
	if layout, _ := wstore.DBGet[*waveobj.LayoutState](env.ctx, env.layoutIds[0]); layout != nil {
		t.Fatalf("source layout still exists")
	}
	ws := env.workspace(t)
	if ws.ActiveTabId != env.tabIds[2] || !reflect.DeepEqual(ws.TabIds, env.tabIds[1:]) {
		t.Fatalf("workspace active=%s tabs=%v", ws.ActiveTabId, ws.TabIds)
	}
	block := env.block(t, moving)
	if block == nil {
		t.Fatalf("moved block was deleted with its emptied tab")
	}
	if block.ParentORef != waveobj.MakeORef(waveobj.OType_Tab, env.tabIds[2]).String() {
		t.Fatalf("parentoref = %q", block.ParentORef)
	}
	if got := env.tab(t, 2).BlockIds; !reflect.DeepEqual(got, []string{env.blocks[2][0], moving}) {
		t.Fatalf("dest blockids = %v", got)
	}
}

func TestMoveBlockToTabEmptiedSourceWithOnlyOtherTabDoesNotCloseWorkspace(t *testing.T) {
	env := makeMoveTestEnv(t, 1, 0)
	if _, err := MoveBlockToTab(env.ctx, env.blocks[0][0], env.tabIds[1], false); err != nil {
		t.Fatalf("move failed: %v", err)
	}
	ws := env.workspace(t)
	if ws.ActiveTabId != env.tabIds[1] || !reflect.DeepEqual(ws.TabIds, env.tabIds[1:]) {
		t.Fatalf("workspace active=%s tabs=%v", ws.ActiveTabId, ws.TabIds)
	}
}

func TestMoveBlockToTabActivateDestination(t *testing.T) {
	env := makeMoveTestEnv(t, 2, 1)
	result, err := MoveBlockToTab(env.ctx, env.blocks[0][0], env.tabIds[1], true)
	if err != nil {
		t.Fatalf("move failed: %v", err)
	}
	if env.workspace(t).ActiveTabId != env.tabIds[1] || result.NewActiveTabId != env.tabIds[1] || result.SourceRemoved {
		t.Fatalf("unexpected state %+v", result)
	}
}

func TestMoveBlockToTabRejectsInvalidTargetsWithoutChanges(t *testing.T) {
	env := makeMoveTestEnv(t, 2, 1)
	other := makeMoveTestEnv(t, 1)
	moving := env.blocks[0][0]

	subBlockId := uuid.NewString()
	err := wstore.DBInsert(env.ctx, &waveobj.Block{
		OID:        subBlockId,
		ParentORef: waveobj.MakeORef(waveobj.OType_Block, moving).String(),
		Meta:       waveobj.MetaMapType{waveobj.MetaKey_View: "term"},
	})
	if err != nil {
		t.Fatal(err)
	}

	snapshot := func() []string {
		var rtn []string
		for _, oref := range []waveobj.ORef{
			waveobj.MakeORef(waveobj.OType_Block, moving),
			waveobj.MakeORef(waveobj.OType_Block, subBlockId),
			waveobj.MakeORef(waveobj.OType_Tab, env.tabIds[0]),
			waveobj.MakeORef(waveobj.OType_Tab, env.tabIds[1]),
			waveobj.MakeORef(waveobj.OType_Tab, other.tabIds[0]),
			waveobj.MakeORef(waveobj.OType_LayoutState, env.layoutIds[0]),
			waveobj.MakeORef(waveobj.OType_LayoutState, env.layoutIds[1]),
			waveobj.MakeORef(waveobj.OType_LayoutState, other.layoutIds[0]),
			waveobj.MakeORef(waveobj.OType_Workspace, env.workspaceId),
			waveobj.MakeORef(waveobj.OType_Workspace, other.workspaceId),
		} {
			obj, err := wstore.DBGetORef(env.ctx, oref)
			if err != nil || obj == nil {
				t.Fatalf("snapshot %s: %v", oref, err)
			}
			data, err := waveobj.ToJson(obj)
			if err != nil {
				t.Fatal(err)
			}
			rtn = append(rtn, string(data))
		}
		return rtn
	}
	before := snapshot()

	cases := []struct {
		name    string
		blockId string
		tabId   string
		wantMsg string
	}{
		{"same tab", moving, env.tabIds[0], "already in tab"},
		{"tab in another workspace", moving, other.tabIds[0], "same workspace"},
		{"missing block", uuid.NewString(), env.tabIds[1], "block not found"},
		{"missing tab", moving, uuid.NewString(), "tab not found"},
		{"sub-block", subBlockId, env.tabIds[1], "sub-block"},
		{"empty block id", "", env.tabIds[1], "blockid is required"},
		{"empty tab id", moving, "", "tabid is required"},
	}
	for _, tc := range cases {
		_, err := MoveBlockToTab(env.ctx, tc.blockId, tc.tabId, true)
		if err == nil || !strings.Contains(err.Error(), tc.wantMsg) {
			t.Fatalf("%s: err = %v, want message containing %q", tc.name, err, tc.wantMsg)
		}
		if after := snapshot(); !reflect.DeepEqual(before, after) {
			t.Fatalf("%s: state changed\nbefore: %v\nafter:  %v", tc.name, before, after)
		}
	}
}

func TestMoveBlockToTabRepeatedMovesKeepBlockInExactlyOneTab(t *testing.T) {
	env := makeMoveTestEnv(t, 2, 1, 1)
	moving := env.blocks[0][0]
	path := []int{1, 2, 0, 1}
	from := 0
	for _, to := range path {
		if _, err := MoveBlockToTab(env.ctx, moving, env.tabIds[to], false); err != nil {
			t.Fatalf("move %d->%d failed: %v", from, to, err)
		}
		from = to
		holders := 0
		for idx := range env.tabIds {
			for _, id := range env.tab(t, idx).BlockIds {
				if id == moving {
					holders++
					if env.block(t, moving).ParentORef != waveobj.MakeORef(waveobj.OType_Tab, env.tabIds[idx]).String() {
						t.Fatalf("parentoref disagrees with tab %d", idx)
					}
				}
			}
		}
		if holders != 1 {
			t.Fatalf("block listed in %d tabs after moving to %d", holders, to)
		}
	}
}
