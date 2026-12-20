// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wshutil"
)

func TestParseArgsAfterDelimiter(t *testing.T) {
	t.Parallel()
	cmd, args, found, err := parseArgsAfterDelimiter([]string{"--", "echo", "hello world"})
	if err != nil || !found || cmd != "echo" || len(args) != 1 || args[0] != "hello world" {
		t.Fatalf("unexpected parse: cmd=%q args=%v found=%v err=%v", cmd, args, found, err)
	}
	_, _, found, err = parseArgsAfterDelimiter([]string{"--"})
	if err == nil || !found {
		t.Fatalf("expected empty command error")
	}
	_, _, found, err = parseArgsAfterDelimiter([]string{"no", "delim"})
	if err != nil || found {
		t.Fatalf("expected no delimiter")
	}
}

func TestMakeRunCommandBlockDefPreservesArgv(t *testing.T) {
	t.Parallel()
	def, err := makeRunCommandBlockDef(runCommandBlockOpts{
		ShellCmd:    "printf",
		CommandArgs: []string{"hello world", "café", "a|b"},
		Cwd:         t.TempDir(),
		Env:         map[string]string{"FOO": "bar"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if def.Meta.GetString(waveobj.MetaKey_View, "") != "term" {
		t.Fatalf("expected term view")
	}
	rawArgs, ok := def.Meta[waveobj.MetaKey_CmdArgs].([]string)
	if !ok || len(rawArgs) != 3 || rawArgs[0] != "hello world" || rawArgs[1] != "café" || rawArgs[2] != "a|b" {
		t.Fatalf("argv not preserved: %#v", def.Meta[waveobj.MetaKey_CmdArgs])
	}
}

func TestLoadBlockDefFromFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "block.json")
	if err := os.WriteFile(path, []byte(`{"meta":{"view":"web","url":"http://localhost:3000"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	def, err := loadBlockDefFromFile(path)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if def.Meta.GetString(waveobj.MetaKey_View, "") != "web" {
		t.Fatalf("unexpected view")
	}
	if err := os.WriteFile(path, []byte(`{"meta":{"view":"web"}}{"meta":{"view":"term"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := loadBlockDefFromFile(path); err == nil {
		t.Fatalf("expected multiple JSON values error")
	}
	if err := os.WriteFile(path, []byte(`{"meta":{}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := loadBlockDefFromFile(path); err == nil {
		t.Fatalf("expected missing view error")
	}
}

func TestResolveTargetTabId(t *testing.T) {
	t.Setenv("WAVETERM_TABID", "ambient-tab")
	got, err := resolveTargetTabId("explicit-tab")
	if err != nil || got != "explicit-tab" {
		t.Fatalf("explicit failed: %q %v", got, err)
	}
	got, err = resolveTargetTabId("")
	if err != nil || got != "ambient-tab" {
		t.Fatalf("ambient failed: %q %v", got, err)
	}
	t.Setenv("WAVETERM_TABID", "")
	if _, err := resolveTargetTabId(""); err == nil {
		t.Fatalf("expected missing tab error")
	}
	if _, err := resolveTargetTabId("   "); err == nil {
		t.Fatalf("expected empty explicit tab error")
	}
}

func stubTabLookup(t *testing.T, fn func(blockId string) (string, error)) *int {
	t.Helper()
	orig := lookupTabIdForBlock
	calls := 0
	lookupTabIdForBlock = func(blockId string) (string, error) {
		calls++
		return fn(blockId)
	}
	t.Cleanup(func() { lookupTabIdForBlock = orig })
	return &calls
}

func TestResolveCurrentTabIdPrefersTheBlocksCurrentTab(t *testing.T) {
	var asked string
	stubTabLookup(t, func(blockId string) (string, error) {
		asked = blockId
		return "current-tab", nil
	})
	if got := resolveCurrentTabId(true, "my-block", "stale-env-tab"); got != "current-tab" {
		t.Fatalf("got %q, want the looked-up tab", got)
	}
	if asked != "my-block" {
		t.Fatalf("looked up %q, want the calling block", asked)
	}
}

func TestResolveCurrentTabIdFallsBackToEnvironment(t *testing.T) {
	calls := stubTabLookup(t, func(blockId string) (string, error) {
		return "", fmt.Errorf("server unavailable")
	})
	if got := resolveCurrentTabId(true, "my-block", "env-tab"); got != "env-tab" {
		t.Fatalf("lookup failure: got %q, want env tab", got)
	}
	stubTabLookup(t, func(blockId string) (string, error) { return "", nil })
	if got := resolveCurrentTabId(true, "my-block", "env-tab"); got != "env-tab" {
		t.Fatalf("empty lookup result: got %q, want env tab", got)
	}
	*calls = 0
	if got := resolveCurrentTabId(true, "", "env-tab"); got != "env-tab" {
		t.Fatalf("no block id: got %q, want env tab", got)
	}
	if got := resolveCurrentTabId(false, "my-block", "env-tab"); got != "env-tab" {
		t.Fatalf("no rpc client: got %q, want env tab", got)
	}
	if *calls != 0 {
		t.Fatalf("lookup must not run without a block id or an rpc client")
	}
}

func TestResolveTargetTabIdExplicitTabDoesNoLookup(t *testing.T) {
	t.Setenv("WAVETERM_BLOCKID", "my-block")
	t.Setenv("WAVETERM_TABID", "ambient-tab")
	calls := stubTabLookup(t, func(blockId string) (string, error) { return "current-tab", nil })
	got, err := resolveTargetTabId("explicit-tab")
	if err != nil || got != "explicit-tab" {
		t.Fatalf("explicit failed: %q %v", got, err)
	}
	if *calls != 0 {
		t.Fatalf("an explicit tab must not trigger a lookup")
	}
}

func TestGetCurrentTabIdUsesLookupWhenConnected(t *testing.T) {
	t.Setenv("WAVETERM_BLOCKID", "my-block")
	t.Setenv("WAVETERM_TABID", "ambient-tab")
	stubTabLookup(t, func(blockId string) (string, error) { return "current-tab", nil })
	if got := getCurrentTabId(); got != "ambient-tab" {
		t.Fatalf("without an rpc client the environment is used, got %q", got)
	}
	origClient := RpcClient
	RpcClient = &wshutil.WshRpc{}
	t.Cleanup(func() { RpcClient = origClient })
	if got := getCurrentTabId(); got != "current-tab" {
		t.Fatalf("with an rpc client the block's tab is used, got %q", got)
	}
}

func TestParseMoveBlockTabId(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"0123abcd-0000-0000-0000-000000000000", "0123abcd-0000-0000-0000-000000000000", false},
		{"tab:0123abcd-0000-0000-0000-000000000000", "0123abcd-0000-0000-0000-000000000000", false},
		{"block:0123abcd-0000-0000-0000-000000000000", "", true},
		{"  ", "", true},
		{"", "", true},
	} {
		got, err := parseMoveBlockTabId(tc.in)
		if (err != nil) != tc.wantErr || got != tc.want {
			t.Fatalf("parseMoveBlockTabId(%q) = %q, %v", tc.in, got, err)
		}
	}
}
