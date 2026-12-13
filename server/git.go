package main

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// Git wraps git operations on the repository. Kept dependency-free via
// os/exec so the server stays a single static binary.
type Git struct {
	Root  string // repo root (contains .git)
	Name  string // bot author/committer name
	Email string // bot author/committer email
}

const gitTimeout = 60 * time.Second

func (g *Git) run(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), gitTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", g.Root}, args...)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return string(out), fmt.Errorf("git %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

// HasRemote reports whether the repo has at least one remote configured.
func (g *Git) HasRemote() bool {
	out, err := g.run("remote")
	return err == nil && strings.TrimSpace(out) != ""
}

// Commit stages and commits a single file (path relative to the repo root)
// with the bot identity, regardless of the machine's global git config.
func (g *Git) Commit(relPath, message string) error {
	if _, err := g.run("add", "--", relPath); err != nil {
		return err
	}
	_, err := g.run(
		"-c", "user.name="+g.Name,
		"-c", "user.email="+g.Email,
		"commit", "-m", message, "--", relPath,
	)
	return err
}

// Push pushes the current branch to origin, creating the remote branch if it
// does not exist yet (avoids requiring a pre-configured upstream).
func (g *Git) Push() error {
	if !g.HasRemote() {
		return errors.New("no remote configured")
	}
	_, err := g.run("push", "origin", "HEAD")
	return err
}
