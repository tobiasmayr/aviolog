package main

import (
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tobiasmayr/aviolog/logbook"
)

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.com",
		"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.com",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v: %s", args, err, out)
	}
	return string(out)
}

// newTestRepo creates the flights directory as its own git repo (the logbook
// repository) with a seed commit and a bare "remote".
func newTestRepo(t *testing.T) (flightsDir, remote string) {
	t.Helper()
	base := t.TempDir()
	flightsDir = filepath.Join(base, "flights")
	remote = filepath.Join(base, "remote.git")
	if err := os.MkdirAll(flightsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	git(t, flightsDir, "init", "-b", "main")
	if err := os.WriteFile(filepath.Join(flightsDir, "seed.txt"), []byte("seed\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	git(t, flightsDir, "add", "seed.txt")
	git(t, flightsDir, "commit", "-m", "seed")
	git(t, flightsDir, "init", "--bare", remote)
	git(t, flightsDir, "remote", "add", "origin", remote)
	return flightsDir, remote
}

func newTestServer(t *testing.T, password string) (*server, string) {
	t.Helper()
	flightsDir, _ := newTestRepo(t)
	s := &server{
		store:   logbook.NewStore(flightsDir),
		git:     &Git{Root: flightsDir, Name: "bot", Email: "bot@example.com"},
		auth:    NewAuth(password),
		flights: flightsDir,
	}
	return s, flightsDir
}

func validFlightJSON() string {
	return `{
		"date": "2025-03-14",
		"departure": "EGLF",
		"arrival": "EGLL",
		"aircraft_type": "C172",
		"registration": "G-ABCD",
		"total": 1.2,
		"dual": 1.0,
		"pic": 1.2,
		"conditions": ["ILS approach x2"],
		"remarks": "test flight"
	}`
}

func TestGitCommitAndPush(t *testing.T) {
	repo, remote := newTestRepo(t)
	g := &Git{Root: repo, Name: "bot", Email: "bot@example.com"}

	if !g.HasRemote() {
		t.Fatal("expected remote")
	}

	// Create and commit a file.
	target := filepath.Join(repo, "flights", "2025", "f.md")
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("---\ndate: 2025-03-14\n---\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := g.Commit("flights/2025/f.md", "flight: test"); err != nil {
		t.Fatal(err)
	}

	log := git(t, repo, "log", "--format=%an %s", "-1")
	if !strings.Contains(log, "bot flight: test") {
		t.Errorf("unexpected log entry: %q", log)
	}

	if err := g.Push(); err != nil {
		t.Fatal(err)
	}
	// Bare remote should now have the commit.
	out := git(t, remote, "log", "--format=%s", "-1")
	if !strings.Contains(out, "flight: test") {
		t.Errorf("remote missing commit: %q", out)
	}
}

func TestGitCommitUsesBotIdentity(t *testing.T) {
	repo, _ := newTestRepo(t)
	g := &Git{Root: repo, Name: "aviolog-bot", Email: "bot@aviolog.local"}
	target := filepath.Join(repo, "x.md")
	if err := os.WriteFile(target, []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := g.Commit("x.md", "msg"); err != nil {
		t.Fatal(err)
	}
	log := git(t, repo, "log", "--format=%an <%ae>", "-1")
	if !strings.Contains(log, "aviolog-bot <bot@aviolog.local>") {
		t.Errorf("unexpected identity: %q", log)
	}
}

func TestCreateFlightHandler(t *testing.T) {
	s, repo := newTestServer(t, "")
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/flights", s.handleCreateFlight)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/api/flights", "application/json", strings.NewReader(validFlightJSON()))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		var body map[string]any
		json.NewDecoder(resp.Body).Decode(&body)
		t.Fatalf("status = %d, body = %v", resp.StatusCode, body)
	}
	var out map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out["pushed"] != true {
		t.Errorf("expected pushed=true, got %v", out)
	}
	id, _ := out["id"].(string)
	if id != "2025-03-14-c172-g-abcd-eglf-egll" {
		t.Errorf("unexpected id %q", id)
	}

	// File exists on disk.
	if _, err := os.Stat(filepath.Join(repo, "2025", id+".md")); err != nil {
		t.Fatalf("flight file missing: %v", err)
	}
	// And is committed.
	log := git(t, repo, "log", "--format=%s", "-1")
	if !strings.Contains(log, "flight: 2025-03-14 EGLF→EGLL C172 G-ABCD") {
		t.Errorf("unexpected commit message: %q", log)
	}
}

func TestCreateFlightValidation(t *testing.T) {
	s, repo := newTestServer(t, "")
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/flights", s.handleCreateFlight)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	cases := []struct{ name, body, wantErr string }{
		{"missing total", `{"date":"2025-03-14","departure":"EGLF","arrival":"EGLL","aircraft_type":"C172","registration":"G-ABCD"}`, "total"},
		{"future date", `{"date":"2999-01-01","departure":"EGLF","arrival":"EGLL","aircraft_type":"C172","registration":"G-ABCD","total":1}`, "future"},
		{"unknown field", `{"date":"2025-03-14","bogus":1}`, "invalid JSON"},
		{"bad date format", `{"date":"14.03.2025","departure":"EGLF","arrival":"EGLL","aircraft_type":"C172","registration":"G-ABCD","total":1}`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, err := http.Post(srv.URL+"/api/flights", "application/json", strings.NewReader(tc.body))
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", resp.StatusCode)
			}
			var out map[string]string
			json.NewDecoder(resp.Body).Decode(&out)
			if tc.wantErr != "" && !strings.Contains(out["error"], tc.wantErr) {
				t.Errorf("error %q missing %q", out["error"], tc.wantErr)
			}
		})
	}
	// No flight files written for invalid requests.
	entries, err := os.ReadDir(repo)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.IsDir() && e.Name() != ".git" && e.Name() != "2025" {
			t.Errorf("unexpected dir %q", e.Name())
		}
	}
}

func TestAuthMiddleware(t *testing.T) {
	s, _ := newTestServer(t, "s3cret")

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/login", s.auth.Login) // login itself must stay open
	mux.Handle("GET /api/flights", s.auth.Middleware(http.HandlerFunc(s.handleListFlights)))
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// Without credentials.
	resp, err := http.Get(srv.URL + "/api/flights")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("unauthenticated status = %d, want 401", resp.StatusCode)
	}

	// Wrong password.
	resp, err = http.Post(srv.URL+"/api/login", "application/json", strings.NewReader(`{"password":"wrong"}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("wrong password status = %d, want 401", resp.StatusCode)
	}

	// Correct password -> session cookie -> authorized.
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Jar: jar}
	resp, err = client.Post(srv.URL+"/api/login", "application/json", strings.NewReader(`{"password":"s3cret"}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d", resp.StatusCode)
	}
	resp, err = client.Get(srv.URL + "/api/flights")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("authenticated status = %d, want 200", resp.StatusCode)
	}

	// Bearer token also works.
	req, _ := http.NewRequest("GET", srv.URL+"/api/flights", nil)
	req.Header.Set("Authorization", "Bearer s3cret")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Errorf("bearer status = %d, want 200", resp.StatusCode)
	}
}
