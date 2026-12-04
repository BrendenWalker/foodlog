package api

import (
	"bytes"
	"io"
	"log"
	"net/http"
	"time"
)

type statusWriter struct {
	http.ResponseWriter
	code int
}

func (w *statusWriter) WriteHeader(code int) {
	w.code = code
	w.ResponseWriter.WriteHeader(code)
}

// AccessLog logs method, path, status, Content-Type, and a short body preview
// for mutating requests. Never logs Authorization. Enable with FOODLOG_DEBUG=1.
func AccessLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		var preview string
		if r.Body != nil && (r.Method == http.MethodPut || r.Method == http.MethodPost || r.Method == http.MethodDelete) {
			body, err := io.ReadAll(io.LimitReader(r.Body, 4096))
			_ = r.Body.Close()
			if err == nil {
				r.Body = io.NopCloser(bytes.NewReader(body))
				preview = string(body)
				if len(preview) > 512 {
					preview = preview[:512] + "…"
				}
			} else {
				r.Body = io.NopCloser(bytes.NewReader(nil))
			}
		}
		sw := &statusWriter{ResponseWriter: w, code: http.StatusOK}
		next.ServeHTTP(sw, r)
		log.Printf("http %s %s -> %d %s ct=%q body=%q",
			r.Method, r.URL.RequestURI(), sw.code, time.Since(start).Round(time.Millisecond),
			r.Header.Get("Content-Type"), preview)
	})
}
