package security

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSecurityMiddlewareAuthHeadersAndRateLimit(t *testing.T) {
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	})

	handler := Wrap(inner, Config{
		APIToken:     "prod-token-123",
		RateLimitRPM: 2,
	})

	// Probes bypass token auth.
	probeReq := httptest.NewRequest(http.MethodGet, "/readyz", nil)
	probeRec := httptest.NewRecorder()
	handler.ServeHTTP(probeRec, probeReq)
	if probeRec.Code != http.StatusOK {
		t.Fatalf("expected /readyz 200 without auth, got %d", probeRec.Code)
	}
	if probeRec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing security header X-Content-Type-Options")
	}

	// API route without token -> 401.
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/v1/clusters/status", nil)
	unauthRec := httptest.NewRecorder()
	handler.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without bearer token, got %d", unauthRec.Code)
	}

	// Valid token passes up to RateLimitRPM=2, 3rd triggers 429.
	for i := 1; i <= 3; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/clusters/status", nil)
		req.RemoteAddr = "10.0.0.5:4321"
		req.Header.Set("Authorization", "Bearer prod-token-123")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if i <= 2 && rec.Code != http.StatusOK {
			t.Fatalf("request %d expected 200, got %d", i, rec.Code)
		}
		if i == 3 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("request 3 expected 429 rate limit, got %d", rec.Code)
		}
	}
}
