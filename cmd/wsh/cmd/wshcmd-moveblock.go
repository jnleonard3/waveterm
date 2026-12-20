// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"fmt"
	"strings"

	"github.com/spf13/cobra"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wshrpc"
	"github.com/wavetermdev/waveterm/pkg/wshrpc/wshclient"
)

var moveBlockCmd = &cobra.Command{
	Use:   "moveblock [block-ref] --tab ID [--focus]",
	Short: "Move a block to another tab",
	Long: `Move a block to another tab in the same workspace. The block keeps running: a terminal's shell,
running program and scrollback carry on. Defaults to the calling block.
With --focus, the destination tab is activated.`,
	Args:                  cobra.MaximumNArgs(1),
	RunE:                  moveBlockRun,
	PreRunE:               preRunSetupRpcClient,
	DisableFlagsInUseLine: true,
}

var (
	moveBlockTabId string
	moveBlockFocus bool
)

func init() {
	rootCmd.AddCommand(moveBlockCmd)
	moveBlockCmd.Flags().StringVar(&moveBlockTabId, "tab", "", "destination tab id (required)")
	moveBlockCmd.Flags().BoolVar(&moveBlockFocus, "focus", false, "activate the destination tab")
}

func parseMoveBlockTabId(tabArg string) (string, error) {
	tabId := strings.TrimSpace(tabArg)
	if tabId == "" {
		return "", fmt.Errorf("--tab is required")
	}
	if oref, err := waveobj.ParseORef(tabId); err == nil {
		if oref.OType != waveobj.OType_Tab {
			return "", fmt.Errorf("--tab must be a tab id, got %q", tabId)
		}
		return oref.OID, nil
	}
	return tabId, nil
}

func moveBlockRun(cmd *cobra.Command, args []string) (rtnErr error) {
	defer func() {
		sendActivity("moveblock", rtnErr == nil)
	}()

	tabId, err := parseMoveBlockTabId(moveBlockTabId)
	if err != nil {
		return err
	}
	blockOverride := ""
	if len(args) > 0 {
		blockOverride = args[0]
	}
	fullORef, err := resolveBlockArgWithOverride(blockOverride)
	if err != nil {
		return err
	}
	if fullORef.OType != waveobj.OType_Block {
		return fmt.Errorf("%q is not a block", fullORef.String())
	}
	err = wshclient.MoveBlockCommand(RpcClient, wshrpc.CommandMoveBlockData{
		BlockId: fullORef.OID,
		TabId:   tabId,
		Focus:   moveBlockFocus,
	}, &wshrpc.RpcOpts{Timeout: 5000})
	if err != nil {
		return fmt.Errorf("moving block: %w", err)
	}
	return nil
}
