package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"time"
)

// main serves the flight log API. The PWA client (milestone 3) and the write
// API (milestone 2) build on this.
func main() {
	addr := flag.String("addr", ":8080", "listen address")
	root := flag.String("flights", "flights", "flights directory")
	flag.Parse()

	store := NewStore(*root)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/flights", func(w http.ResponseWriter, r *http.Request) {
		flights, errs := store.LoadAll()
		if len(errs) > 0 {
			log.Printf("warnings: %v", errs)
		}
		if flights == nil {
			flights = []Flight{}
		}
		writeJSON(w, http.StatusOK, flights)
	})

	srv := &http.Server{
		Addr:         *addr,
		Handler:      mux,
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 30 * time.Second,
	}
	log.Printf("aviolog server listening on %s, flights root %s", *addr, *root)
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func init() {
	// Ensure the flights directory exists so the server starts cleanly on a
	// fresh checkout.
	if _, err := os.Stat("flights"); os.IsNotExist(err) {
		_ = os.MkdirAll("flights", 0o755)
	}
}