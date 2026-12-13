package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// Auth implements single-password auth with in-memory sessions (cookie) and
// optional bearer tokens for API clients. Single-user, self-hosted; sessions
// live for the process lifetime.
type Auth struct {
	password string // empty => auth disabled (development)

	mu       sync.Mutex
	sessions map[string]time.Time
}

const (
	sessionCookie = "aviolog_session"
	sessionTTL    = 30 * 24 * time.Hour
)

func NewAuth(password string) *Auth {
	return &Auth{password: password, sessions: map[string]time.Time{}}
}

func (a *Auth) enabled() bool { return a.password != "" }

// Login authenticates with a password and sets a session cookie.
func (a *Auth) Login(w http.ResponseWriter, r *http.Request) {
	if !a.enabled() {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid JSON body"})
		return
	}
	if subtle.ConstantTimeCompare([]byte(req.Password), []byte(a.password)) != 1 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "wrong password"})
		return
	}
	token := newToken()
	a.mu.Lock()
	a.sessions[token] = time.Now().Add(sessionTTL)
	a.mu.Unlock()
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	})
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// valid reports whether the request carries a valid session cookie or bearer
// token matching the password.
func (a *Auth) valid(r *http.Request) bool {
	if !a.enabled() {
		return true
	}
	if c, err := r.Cookie(sessionCookie); err == nil {
		a.mu.Lock()
		expiry, ok := a.sessions[c.Value]
		a.mu.Unlock()
		if ok && time.Now().Before(expiry) {
			a.mu.Lock()
			a.sessions[c.Value] = time.Now().Add(sessionTTL) // sliding expiry
			a.mu.Unlock()
			return true
		}
	}
	if tok := bearerToken(r); tok != "" &&
		subtle.ConstantTimeCompare([]byte(tok), []byte(a.password)) == 1 {
		return true
	}
	return false
}

// Middleware rejects unauthenticated requests with 401 when a password is set.
func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !a.valid(r) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func bearerToken(r *http.Request) string {
	const prefix = "Bearer "
	auth := r.Header.Get("Authorization")
	if len(auth) > len(prefix) && auth[:len(prefix)] == prefix {
		return auth[len(prefix):]
	}
	return ""
}

func newToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}
