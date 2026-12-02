package ssh

import (
	"errors"
	"strings"
	"testing"

	"github.com/oines/astralops/pkg/protocol"
)

func TestConnectionFailureKeepsEndpointInHostDiagnostics(t *testing.T) {
	var reason string
	manager := NewManager(Deps{StopWorkspaceSessions: func(_ string, message string) { reason = message }})
	ws := protocol.Workspace{ID: "ws_test", Target: "ssh", SSH: &protocol.SSHConfig{Endpoint: "agent@192.0.2.1"}}
	err := manager.finishFailedOperation(ws, errors.New("connection failed: "+ws.SSH.Endpoint))
	if reason == "" || err.Error() != reason || strings.Contains(reason, "192.0.2.1") {
		t.Fatalf("unexpected agent error %q", reason)
	}
	if !strings.Contains(manager.by[ws.ID].state.Message, ws.SSH.Endpoint) {
		t.Fatal("missing host diagnostics")
	}
}
