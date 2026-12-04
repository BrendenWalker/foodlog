package auth

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/BrendenWalker/foodlog/server/internal/config"
)

type ctxKey int

const userIDKey ctxKey = 1

type credential struct {
	userID string
	hash   []byte
}

type Guard struct {
	creds      []credential
	trustProxy bool
	mu         sync.Mutex
	fails      map[string][]time.Time
}

func New(creds []config.Credential, trustProxy bool) *Guard {
	out := make([]credential, 0, len(creds))
	for _, c := range creds {
		sum := sha256.Sum256([]byte(c.Secret))
		out = append(out, credential{userID: c.UserID, hash: sum[:]})
	}
	return &Guard{creds: out, trustProxy: trustProxy, fails: map[string][]time.Time{}}
}

func UserID(ctx context.Context) (string, bool) {
	v, ok := ctx.Value(userIDKey).(string)
	return v, ok && v != ""
}

func WithUserID(ctx context.Context, userID string) context.Context {
	return context.WithValue(ctx, userIDKey, userID)
}

func (g *Guard) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			next.ServeHTTP(w, r)
			return
		}
		ip := clientIP(r, g.trustProxy)
		if g.blocked(ip) {
			http.Error(w, "Too many auth failures. Try again later.", http.StatusTooManyRequests)
			return
		}
		got := bearer(r.Header.Get("Authorization"))
		userID, ok := g.match(got)
		if !ok {
			g.fail(ip)
			w.Header().Set("WWW-Authenticate", `Bearer realm="foodlog"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r.WithContext(WithUserID(r.Context(), userID)))
	})
}

func (g *Guard) match(secret string) (string, bool) {
	if secret == "" || len(g.creds) == 0 {
		return "", false
	}
	got := g.hash(secret)
	var matched string
	var hits int
	for _, c := range g.creds {
		if subtle.ConstantTimeCompare(got, c.hash) == 1 {
			matched = c.userID
			hits++
		}
	}
	// Constant-time-ish: always walk all creds; accept only exactly one hit.
	if hits == 1 {
		return matched, true
	}
	return "", false
}

func (g *Guard) hash(secret string) []byte {
	sum := sha256.Sum256([]byte(secret))
	return sum[:]
}

func (g *Guard) fail(ip string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	cut := now.Add(-5 * time.Minute)
	kept := g.fails[ip][:0]
	for _, t := range g.fails[ip] {
		if t.After(cut) {
			kept = append(kept, t)
		}
	}
	g.fails[ip] = append(kept, now)
}

func (g *Guard) blocked(ip string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	cut := now.Add(-5 * time.Minute)
	kept := g.fails[ip][:0]
	for _, t := range g.fails[ip] {
		if t.After(cut) {
			kept = append(kept, t)
		}
	}
	g.fails[ip] = kept
	return len(kept) >= 20
}

func bearer(header string) string {
	const prefix = "Bearer "
	if len(header) < len(prefix) || !strings.EqualFold(header[:len(prefix)], prefix) {
		return ""
	}
	return strings.TrimSpace(header[len(prefix):])
}

func clientIP(r *http.Request, trustProxy bool) string {
	if trustProxy {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			// HAProxy appends the client; the rightmost hop is the immediate client
			// when the proxy overwrites/append correctly. Take the first (leftmost)
			// original client address from a trusted proxy chain.
			parts := strings.Split(xff, ",")
			return strings.TrimSpace(parts[0])
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
