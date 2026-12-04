package security

import (
	"crypto/subtle"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Config struct {
	APIToken     string
	RateLimitRPM int
}

func ConfigFromEnv() Config {
	rpm := 300
	if raw := strings.TrimSpace(os.Getenv("DEVOPS_RATE_LIMIT_RPM")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			rpm = parsed
		}
	}
	return Config{
		APIToken:     strings.TrimSpace(os.Getenv("DEVOPS_API_TOKEN")),
		RateLimitRPM: rpm,
	}
}

type ipWindow struct {
	timestamps []time.Time
}

type RateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	clients map[string]*ipWindow
}

func NewRateLimiter(limitPerMinute int) *RateLimiter {
	return &RateLimiter{
		limit:   limitPerMinute,
		window:  time.Minute,
		clients: make(map[string]*ipWindow),
	}
}

func (rl *RateLimiter) Allow(clientKey string, now time.Time) bool {
	if rl == nil || rl.limit <= 0 {
		return true
	}

	rl.mu.Lock()
	defer rl.mu.Unlock()

	win, ok := rl.clients[clientKey]
	if !ok {
		win = &ipWindow{}
		rl.clients[clientKey] = win
	}

	cutoff := now.Add(-rl.window)
	kept := win.timestamps[:0]
	for _, ts := range win.timestamps {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	win.timestamps = kept

	if len(win.timestamps) >= rl.limit {
		return false
	}
	win.timestamps = append(win.timestamps, now)
	return true
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

// Wrap applies security headers, optional bearer token auth, per-IP rate limiting,
// and structured request audit logging (excluding /health and /readyz probes from auth).
func Wrap(next http.Handler, cfg Config) http.Handler {
	limiter := NewRateLimiter(cfg.RateLimitRPM)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")

		isProbe := r.URL.Path == "/health" || r.URL.Path == "/readyz"

		if !isProbe && cfg.APIToken != "" {
			authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
			provided := strings.TrimPrefix(authHeader, "Bearer ")
			if authHeader == "" || !strings.HasPrefix(authHeader, "Bearer ") ||
				subtle.ConstantTimeCompare([]byte(provided), []byte(cfg.APIToken)) != 1 {
				writeSecurityError(w, http.StatusUnauthorized, "Missing or invalid DevOps Engine API bearer token")
				return
			}
		}

		clientIP := extractClientIP(r)
		if !isProbe && !limiter.Allow(clientIP, start) {
			w.Header().Set("Retry-After", "60")
			writeSecurityError(w, http.StatusTooManyRequests, "Rate limit exceeded; retry shortly")
			return
		}

		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)

		if !isProbe {
			log.Printf("AUDIT method=%s path=%s status=%d duration_ms=%.1f ip=%s",
				r.Method,
				r.URL.Path,
				rec.status,
				float64(time.Since(start).Microseconds())/1000.0,
				clientIP,
			)
		}
	})
}

func extractClientIP(r *http.Request) string {
	if fwd := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); fwd != "" {
		first := strings.TrimSpace(strings.Split(fwd, ",")[0])
		if first != "" {
			return first
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	if r.RemoteAddr != "" {
		return r.RemoteAddr
	}
	return "unknown"
}

func writeSecurityError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
