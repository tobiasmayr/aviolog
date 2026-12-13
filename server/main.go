package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// server ties the flight store, git repo, and auth together.
type server struct {
	store    *Store
	git      *Git
	auth     *Auth
	repoRoot string
	flights  string // flights dir, absolute

	mu sync.Mutex // serialises file writes + git operations
}

// main serves the flight log API. The PWA client (milestone 3) builds on this.
func main() {
	addr := flag.String("addr", ":8080", "listen address")
	flightsDir := flag.String("flights", "flights", "flights directory")
	repoRoot := flag.String("repo", ".", "git repository root")
	flag.Parse()

	absFlights, err := filepath.Abs(*flightsDir)
	if err != nil {
		log.Fatal(err)
	}
	absRepo, err := filepath.Abs(*repoRoot)
	if err != nil {
		log.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(absRepo, ".git")); err != nil {
		log.Fatalf("repo root %s does not look like a git repository", absRepo)
	}
	if err := os.MkdirAll(absFlights, 0o755); err != nil {
		log.Fatal(err)
	}

	name := envOr("AVIOLOG_GIT_NAME", "aviolog-bot")
	email := envOr("AVIOLOG_GIT_EMAIL", "aviolog-bot@localhost")

	s := &server{
		store:    NewStore(absFlights),
		git:      &Git{Root: absRepo, Name: name, Email: email},
		auth:     NewAuth(os.Getenv("AVIOLOG_PASSWORD")),
		repoRoot: absRepo,
		flights:  absFlights,
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("POST /api/login", s.auth.Login)
	mux.Handle("GET /api/flights", s.auth.Middleware(http.HandlerFunc(s.handleListFlights)))
	mux.Handle("GET /api/flights/", s.auth.Middleware(http.HandlerFunc(s.handleGetFlight)))
	mux.Handle("POST /api/flights", s.auth.Middleware(http.HandlerFunc(s.handleCreateFlight)))

	srv := &http.Server{
		Addr:         *addr,
		Handler:      mux,
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 60 * time.Second,
	}
	log.Printf("aviolog server listening on %s, flights root %s, repo %s (auth %s)",
		*addr, absFlights, absRepo, authStatus(s.auth))
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

func authStatus(a *Auth) string {
	if a.enabled() {
		return "enabled"
	}
	return "disabled (set AVIOLOG_PASSWORD)"
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func (s *server) handleListFlights(w http.ResponseWriter, r *http.Request) {
	flights, errs := s.store.LoadAll()
	if len(errs) > 0 {
		log.Printf("warnings: %v", errs)
	}
	if flights == nil {
		flights = []Flight{}
	}
	writeJSON(w, http.StatusOK, flights)
}

func (s *server) handleGetFlight(w http.ResponseWriter, r *http.Request) {
	id := filepath.Base(r.URL.Path) // /api/flights/<id>
	f, err := s.store.Find(id)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, f)
}

// handleCreateFlight validates the request, writes the markdown file, commits
// it to git, and best-effort pushes to the configured remote. The commit is
// the source of truth; a failed push is reported as a warning in the response
// and retried by the next successful create.
func (s *server) handleCreateFlight(w http.ResponseWriter, r *http.Request) {
	var f Flight
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&f); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON: " + err.Error()})
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	path, err := s.store.Save(&f)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	// Path of the new file relative to the repo root.
	relToRepo, err := filepath.Rel(s.repoRoot, filepath.Join(s.flights, path))
	if err != nil {
		relToRepo = path
	}
	msg := fmt.Sprintf("flight: %s %s→%s %s %s (%.1fh)",
		f.Date.Format("2006-01-02"), f.Departure, f.Arrival,
		f.AircraftType, f.Registration, f.Total)

	if err := s.git.Commit(relToRepo, msg); err != nil {
		log.Printf("git commit failed: %v", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{
			"error": "flight saved but git commit failed: " + err.Error(),
		})
		return
	}

	resp := map[string]any{"id": f.ID, "path": f.Path, "pushed": false}
	if s.git.HasRemote() {
		if err := s.git.Push(); err != nil {
			log.Printf("git push failed (will retry on next write): %v", err)
			resp["warning"] = "push failed: " + err.Error()
		} else {
			resp["pushed"] = true
		}
	} else {
		resp["warning"] = "no git remote configured; commit is local only"
	}
	writeJSON(w, http.StatusCreated, resp)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
