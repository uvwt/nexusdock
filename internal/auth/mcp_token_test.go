package auth

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestMCPTokenStorePersistsAndResets(t *testing.T) {
	dataDir := t.TempDir()
	store, err := NewMCPTokenStore(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	first := store.Token()
	if len(first) != 64 {
		t.Fatalf("token length=%d want=64", len(first))
	}

	path := filepath.Join(dataDir, "secrets", "mcp-access-token")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		if got := info.Mode().Perm(); got != 0o600 {
			t.Fatalf("token mode=%o want=600", got)
		}
	}
	readOnlyPath := filepath.Join(dataDir, "secrets", "mcp-readonly-token")
	readOnlyInfo, err := os.Stat(readOnlyPath)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && readOnlyInfo.Mode().Perm() != 0o600 {
		t.Fatalf("readonly token mode=%o want=600", readOnlyInfo.Mode().Perm())
	}
	readOnly := store.ReadOnlyToken()
	if len(readOnly) != 64 || readOnly == first {
		t.Fatalf("readonly token must be an independent 64-char token, got len=%d same=%v", len(readOnly), readOnly == first)
	}

	reopened, err := NewMCPTokenStore(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.Token() != first {
		t.Fatal("reopened store did not keep token")
	}

	second, err := reopened.Reset()
	if err != nil {
		t.Fatal(err)
	}
	if second == first || reopened.Token() != second {
		t.Fatal("reset did not replace token")
	}
	if reopened.ReadOnlyToken() != readOnly {
		t.Fatal("resetting the full token rotated the readonly token")
	}

	reopenedAgain, err := NewMCPTokenStore(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if reopenedAgain.Token() != second {
		t.Fatal("reset token did not persist")
	}
	if reopenedAgain.ReadOnlyToken() != readOnly {
		t.Fatal("reopened store lost readonly token")
	}

	secondReadOnly, err := reopenedAgain.ResetReadOnly()
	if err != nil {
		t.Fatal(err)
	}
	if len(secondReadOnly) != 64 || secondReadOnly == readOnly || secondReadOnly == second {
		t.Fatalf("reset readonly token invalid: len=%d sameOld=%v sameFull=%v", len(secondReadOnly), secondReadOnly == readOnly, secondReadOnly == second)
	}
	if reopenedAgain.Token() != second {
		t.Fatal("resetting readonly token modified full token")
	}

	reopenedThird, err := NewMCPTokenStore(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if reopenedThird.ReadOnlyToken() != secondReadOnly || reopenedThird.Token() != second {
		t.Fatal("reset readonly token did not persist independently")
	}
}
