package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/BrendenWalker/foodlog/server/internal/config"
)

func TestMatchSetsUserID(t *testing.T) {
	g := New([]config.Credential{
		{UserID: "alice", Secret: "sixteen-chars-aa"},
		{UserID: "bob", Secret: "sixteen-chars-bb"},
	}, false)
	var gotUser string
	h := g.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, ok := UserID(r.Context())
		if !ok {
			t.Fatal("missing user")
		}
		gotUser = u
		w.WriteHeader(http.StatusNoContent)
	}))

	req := httptest.NewRequest(http.MethodGet, "/v1/meta", nil)
	req.Header.Set("Authorization", "Bearer sixteen-chars-bb")
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	if rr.Code != http.StatusNoContent || gotUser != "bob" {
		t.Fatalf("status=%d user=%q", rr.Code, gotUser)
	}
}

func TestRotationKeepsSameUser(t *testing.T) {
	old := New([]config.Credential{{UserID: "alice", Secret: "sixteen-chars-old"}}, false)
	req := httptest.NewRequest(http.MethodGet, "/v1/meta", nil)
	req.Header.Set("Authorization", "Bearer sixteen-chars-old")
	var user string
	old.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, _ = UserID(r.Context())
	})).ServeHTTP(httptest.NewRecorder(), req)
	if user != "alice" {
		t.Fatalf("old=%q", user)
	}

	rotated := New([]config.Credential{{UserID: "alice", Secret: "sixteen-chars-new"}}, false)
	req2 := httptest.NewRequest(http.MethodGet, "/v1/meta", nil)
	req2.Header.Set("Authorization", "Bearer sixteen-chars-new")
	user = ""
	rotated.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, _ = UserID(r.Context())
	})).ServeHTTP(httptest.NewRecorder(), req2)
	if user != "alice" {
		t.Fatalf("rotated user=%q", user)
	}

	req3 := httptest.NewRequest(http.MethodGet, "/v1/meta", nil)
	req3.Header.Set("Authorization", "Bearer sixteen-chars-old")
	rr := httptest.NewRecorder()
	rotated.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("old secret should fail")
	})).ServeHTTP(rr, req3)
	if rr.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d", rr.Code)
	}
}

func TestIgnoresXFFUnlessTrustProxy(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "10.0.0.5:1234"
	req.Header.Set("X-Forwarded-For", "1.2.3.4")
	if got := clientIP(req, false); got != "10.0.0.5" {
		t.Fatalf("untrusted got %q", got)
	}
	if got := clientIP(req, true); got != "1.2.3.4" {
		t.Fatalf("trusted got %q", got)
	}
}
