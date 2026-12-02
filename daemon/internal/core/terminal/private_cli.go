package terminal

import (
	"context"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"github.com/oines/astralops/daemon/internal/apperrors"
	"github.com/oines/astralops/pkg/protocol"
)

func (m *Manager) openPrivateCLI(ctx context.Context, ws protocol.Workspace, client string, cols, rows uint16) (terminalOpenResult, error) {
	switch client {
	case "codex", "claude", "agy":
	default:
		return terminalOpenResult{}, apperrors.New(http.StatusBadRequest, "private_cli_invalid", "Unknown private CLI")
	}
	if ws.Target != "ssh" || ws.SSH == nil {
		return terminalOpenResult{}, apperrors.New(http.StatusBadRequest, "private_cli_workspace", "Choose an SSH project")
	}
	launcher := os.Getenv("ASTRALOPS_PRIVATE_CLI_LAUNCHER")
	if runtime.GOOS != "linux" || !filepath.IsAbs(launcher) {
		return terminalOpenResult{}, apperrors.New(http.StatusServiceUnavailable, "private_cli_unavailable", "Install the private CLI service on the Linux Host")
	}
	if s, err := os.Stat(launcher); err != nil || !s.Mode().IsRegular() {
		return terminalOpenResult{}, apperrors.New(http.StatusServiceUnavailable, "private_cli_unavailable", "Private CLI launcher is missing on the Host")
	}
	docker, err := exec.LookPath("docker")
	if err != nil {
		return terminalOpenResult{}, apperrors.New(http.StatusServiceUnavailable, "docker_unavailable", "Docker is missing on the Host")
	}
	image := os.Getenv("ASTRALOPS_CLI_IMAGE")
	if image == "" {
		image = "astralops-private-cli"
	}
	check, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := exec.CommandContext(check, docker, "image", "inspect", image).Run(); err != nil {
		return terminalOpenResult{}, apperrors.New(http.StatusServiceUnavailable, "private_cli_image_unavailable", "Check Docker access and load the private CLI image on the Host")
	}
	helper, err := os.Executable()
	if err != nil {
		return terminalOpenResult{}, err
	}
	dir, err := os.MkdirTemp("", "astralops-cli-")
	if err != nil {
		return terminalOpenResult{}, err
	}
	session := newTerminalSession(ws.ID, ws.Agent, ws.Target, "", client)
	name := "astralops-" + session.id
	cmd := exec.Command("bash", launcher, client, ws.ID)
	cmd.Dir = dir
	cmd.Env = append(terminalEnv(os.Environ()), "ASTRALOPS_HELPER="+helper, "TMPDIR="+dir, "ASTRALOPS_CONTAINER_NAME="+name)
	session.privateCleanup = func() {
		stop, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		_ = exec.CommandContext(stop, docker, "rm", "-f", name).Run()
		_ = os.RemoveAll(dir)
	}
	result, err := m.startHostPTY(ws, session, cmd, cols, rows)
	if err != nil {
		_ = os.RemoveAll(dir)
	}
	return result, err
}
