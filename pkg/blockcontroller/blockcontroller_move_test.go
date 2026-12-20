// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package blockcontroller

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

var testWStoreOnce sync.Once

func initTestWStore(t *testing.T) {
	t.Helper()
	var initErr error
	testWStoreOnce.Do(func() {
		dir, err := os.MkdirTemp("", "blockcontroller-move-test-")
		if err != nil {
			initErr = err
			return
		}
		wavebase.DataHome_VarCache = dir
		if initErr = os.MkdirAll(filepath.Join(dir, wavebase.WaveDBDir), 0700); initErr != nil {
			return
		}
		initErr = wstore.InitWStore()
	})
	if initErr != nil {
		t.Fatalf("cannot init test wstore: %v", initErr)
	}
}

type fakeController struct {
	status  string
	stopped atomic.Int32
}

func (c *fakeController) Start(ctx context.Context, blockMeta waveobj.MetaMapType, rtOpts *waveobj.RuntimeOpts, force bool) error {
	return nil
}

func (c *fakeController) Stop(graceful bool, newStatus string, destroy bool) {
	c.stopped.Add(1)
}

func (c *fakeController) GetRuntimeStatus() *BlockControllerRuntimeStatus {
	return &BlockControllerRuntimeStatus{ShellProcStatus: c.status, ShellProcExitCode: 3}
}

func (c *fakeController) GetConnName() string { return "" }

func (c *fakeController) SendInput(input *BlockInputUnion) error { return nil }

func TestMovedBlockMarkerAppliesToFirstNonForcedResyncOnly(t *testing.T) {
	blockId := uuid.NewString()
	if takeMovedBlockMarker(blockId, false) {
		t.Fatalf("unmoved block must not skip the done-controller restart")
	}
	MarkBlockMoved(blockId)
	if !takeMovedBlockMarker(blockId, false) {
		t.Fatalf("first resync after a move must skip the done-controller restart")
	}
	if takeMovedBlockMarker(blockId, false) {
		t.Fatalf("only the first resync after a move is guarded")
	}
}

func TestMovedBlockMarkerIsClearedByForcedResyncAndDestroy(t *testing.T) {
	blockId := uuid.NewString()
	MarkBlockMoved(blockId)
	if takeMovedBlockMarker(blockId, true) {
		t.Fatalf("a forced restart is never guarded")
	}
	if takeMovedBlockMarker(blockId, false) {
		t.Fatalf("a forced resync consumes the marker")
	}

	MarkBlockMoved(blockId)
	DestroyBlockController(blockId)
	if takeMovedBlockMarker(blockId, false) {
		t.Fatalf("destroying the controller clears the marker")
	}
}

func TestResyncAfterMoveKeepsFinishedControllerAndItsStatus(t *testing.T) {
	initTestWStore(t)
	ctx := context.Background()
	blockId := uuid.NewString()
	err := wstore.DBInsert(ctx, &waveobj.Block{
		OID:  blockId,
		Meta: waveobj.MetaMapType{waveobj.MetaKey_View: "term", waveobj.MetaKey_Controller: BlockController_Cmd, waveobj.MetaKey_CmdRunOnStart: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	finished := &fakeController{status: Status_Done}
	registerController(blockId, finished)
	defer deleteController(blockId)

	MarkBlockMoved(blockId)
	if err := ResyncController(ctx, uuid.NewString(), blockId, &waveobj.RuntimeOpts{}, false); err != nil {
		t.Fatalf("resync failed: %v", err)
	}
	if getController(blockId) != Controller(finished) {
		t.Fatalf("finished controller was replaced by the resync")
	}
	if finished.stopped.Load() != 0 {
		t.Fatalf("finished controller was stopped by the resync")
	}
	if status := getController(blockId).GetRuntimeStatus(); status.ShellProcStatus != Status_Done || status.ShellProcExitCode != 3 {
		t.Fatalf("exit status lost: %+v", status)
	}
}
