package config

import (
	"testing"
)

func TestParseSecretsList(t *testing.T) {
	creds, err := parseSecretsList("alice:sixteen-chars-aa,bob:sixteen-chars-bb")
	if err != nil {
		t.Fatal(err)
	}
	if len(creds) != 2 || creds[0].UserID != "alice" || creds[1].Secret != "sixteen-chars-bb" {
		t.Fatalf("%+v", creds)
	}
}

func TestParseSecretsListSecretWithColon(t *testing.T) {
	creds, err := parseSecretsList("alice:has:colons:sixteen")
	if err != nil {
		t.Fatal(err)
	}
	if creds[0].Secret != "has:colons:sixteen" {
		t.Fatalf("secret=%q", creds[0].Secret)
	}
}

func TestParseSecretsListRejectsDupesAndShort(t *testing.T) {
	if _, err := parseSecretsList("alice:short"); err == nil {
		t.Fatal("expected short secret error")
	}
	if _, err := parseSecretsList("Alice:sixteen-chars-aa"); err == nil {
		t.Fatal("expected invalid name")
	}
	if _, err := parseSecretsList("alice:sixteen-chars-aa,alice:sixteen-chars-bb"); err == nil {
		t.Fatal("expected dup user")
	}
	if _, err := parseSecretsList("alice:sixteen-chars-aa,bob:sixteen-chars-aa"); err == nil {
		t.Fatal("expected dup secret")
	}
}

func TestLoadLegacySecret(t *testing.T) {
	t.Setenv("DATABASE_URL", "sqlite:./x.db")
	t.Setenv("FOODLOG_SYNC_SECRET", "sixteen-chars-ok!")
	t.Setenv("FOODLOG_SYNC_SECRETS", "")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Credentials) != 1 || cfg.Credentials[0].UserID != DefaultUserID {
		t.Fatalf("%+v", cfg.Credentials)
	}
}

func TestLoadSecretsPrefersList(t *testing.T) {
	t.Setenv("DATABASE_URL", "sqlite:./x.db")
	t.Setenv("FOODLOG_SYNC_SECRET", "sixteen-chars-old")
	t.Setenv("FOODLOG_SYNC_SECRETS", "brenden:sixteen-chars-new")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Credentials) != 1 || cfg.Credentials[0].UserID != "brenden" {
		t.Fatalf("%+v", cfg.Credentials)
	}
}
