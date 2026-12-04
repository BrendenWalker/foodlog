package config

import (
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
)

const (
	DefaultUserID   = "default"
	MinSecretLength = 16
)

var userIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

// Credential is one named sync secret. UserID is the data partition key.
type Credential struct {
	UserID string
	Secret string
}

type Config struct {
	Addr        string
	DatabaseURL string
	Credentials []Credential
	TrustProxy  bool
	Debug       bool
	CORSOrigins []string
	MaxBytes    int64
}

func Load() (Config, error) {
	cfg := Config{
		Addr:        env("FOODLOG_ADDR", ":8080"),
		DatabaseURL: env("DATABASE_URL", ""),
		MaxBytes:    5 << 20,
		TrustProxy:  envTruthy("FOODLOG_TRUST_PROXY"),
		Debug:       envTruthy("FOODLOG_DEBUG"),
	}
	if raw := strings.TrimSpace(os.Getenv("FOODLOG_MAX_BYTES")); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n < 1024 {
			return Config{}, fmt.Errorf("FOODLOG_MAX_BYTES must be an integer >= 1024")
		}
		cfg.MaxBytes = n
	}
	if cfg.DatabaseURL == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required (postgres://... or sqlite:path.db)")
	}

	creds, err := loadCredentials()
	if err != nil {
		return Config{}, err
	}
	cfg.Credentials = creds

	origins := strings.TrimSpace(os.Getenv("FOODLOG_CORS_ORIGINS"))
	if origins == "" {
		cfg.CORSOrigins = []string{"*"}
	} else {
		for _, part := range strings.Split(origins, ",") {
			part = strings.TrimSpace(part)
			if part != "" {
				cfg.CORSOrigins = append(cfg.CORSOrigins, part)
			}
		}
	}
	return cfg, nil
}

func loadCredentials() ([]Credential, error) {
	if raw := strings.TrimSpace(os.Getenv("FOODLOG_SYNC_SECRETS")); raw != "" {
		return parseSecretsList(raw)
	}
	secret := strings.TrimSpace(os.Getenv("FOODLOG_SYNC_SECRET"))
	if secret == "" {
		return nil, fmt.Errorf("FOODLOG_SYNC_SECRETS or FOODLOG_SYNC_SECRET is required")
	}
	if len(secret) < MinSecretLength {
		return nil, fmt.Errorf("FOODLOG_SYNC_SECRET must be at least %d characters", MinSecretLength)
	}
	return []Credential{{UserID: DefaultUserID, Secret: secret}}, nil
}

func parseSecretsList(raw string) ([]Credential, error) {
	parts := strings.Split(raw, ",")
	out := make([]Credential, 0, len(parts))
	seenUser := map[string]struct{}{}
	seenSecret := map[string]struct{}{}
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		name, secret, ok := strings.Cut(part, ":")
		name = strings.TrimSpace(name)
		secret = strings.TrimSpace(secret)
		if !ok || name == "" || secret == "" {
			return nil, fmt.Errorf("FOODLOG_SYNC_SECRETS entries must be name:token (got %q)", part)
		}
		if !userIDPattern.MatchString(name) {
			return nil, fmt.Errorf("invalid user name %q (want [a-z][a-z0-9_]*)", name)
		}
		if len(secret) < MinSecretLength {
			return nil, fmt.Errorf("secret for %q must be at least %d characters", name, MinSecretLength)
		}
		if _, dup := seenUser[name]; dup {
			return nil, fmt.Errorf("duplicate user name %q in FOODLOG_SYNC_SECRETS", name)
		}
		if _, dup := seenSecret[secret]; dup {
			return nil, fmt.Errorf("duplicate secret in FOODLOG_SYNC_SECRETS")
		}
		seenUser[name] = struct{}{}
		seenSecret[secret] = struct{}{}
		out = append(out, Credential{UserID: name, Secret: secret})
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("FOODLOG_SYNC_SECRETS is empty")
	}
	return out, nil
}

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envTruthy(key string) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	return v == "1" || v == "true" || v == "yes" || v == "on"
}
