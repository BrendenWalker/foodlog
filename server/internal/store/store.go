package store

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// dateKeyPath matches zero-padded yyyy-MM-dd path ids (PWA dateKey shape).
var dateKeyPath = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// Table names match the PWA sync surface.
var Tables = []string{
	"foods",
	"foodComponents",
	"entries",
	"targets",
	"weights",
	"weightGoals",
	"activeEnergy",
	"categories",
	"distribution",
}

type Meta map[string]int64

// Store is the DB-agnostic root: migrate/ping plus per-user scopes.
type Store interface {
	Close() error
	Ping(ctx context.Context) error
	Migrate(ctx context.Context) error
	For(userID string) UserStore
}

// UserStore is the persistence surface for one user's partition.
type UserStore interface {
	Meta(ctx context.Context) (Meta, error)

	List(ctx context.Context, table string) ([]json.RawMessage, error)
	Put(ctx context.Context, table, id string, doc json.RawMessage) error
	Delete(ctx context.Context, table, id string) error
	ReplaceAll(ctx context.Context, table string, docs []json.RawMessage) error

	SeenMutation(ctx context.Context, id string) (bool, error)
	RememberMutation(ctx context.Context, id string) error
}

func Open(databaseURL string) (Store, error) {
	raw := strings.TrimSpace(databaseURL)
	if raw == "" {
		return nil, fmt.Errorf("empty DATABASE_URL")
	}
	if strings.HasPrefix(raw, "sqlite:") {
		path := strings.TrimPrefix(raw, "sqlite:")
		if path == "" {
			return nil, fmt.Errorf("sqlite path is empty")
		}
		return openSQLite(path)
	}
	u, err := url.Parse(raw)
	if err == nil && (u.Scheme == "postgres" || u.Scheme == "postgresql") {
		return openPostgres(raw)
	}
	if strings.HasPrefix(raw, "file:") || strings.HasSuffix(raw, ".db") || strings.HasSuffix(raw, ".sqlite") {
		path := strings.TrimPrefix(raw, "file:")
		return openSQLite(path)
	}
	return nil, fmt.Errorf("unsupported DATABASE_URL (use postgres://... or sqlite:./foodlog.db)")
}

func ValidTable(name string) bool {
	for _, t := range Tables {
		if t == name {
			return true
		}
	}
	return false
}

func DocID(table string, doc json.RawMessage) (string, error) {
	if table == "distribution" {
		return "distribution", nil
	}
	if table == "categories" {
		var row struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(doc, &row); err != nil || strings.TrimSpace(row.ID) == "" {
			return "", fmt.Errorf("category is missing id")
		}
		return row.ID, nil
	}
	if table == "targets" {
		var row struct {
			EffectiveDate string `json:"effectiveDate"`
		}
		if err := json.Unmarshal(doc, &row); err != nil || strings.TrimSpace(row.EffectiveDate) == "" {
			return "", fmt.Errorf("target is missing effectiveDate")
		}
		return row.EffectiveDate, nil
	}
	if table == "weights" || table == "activeEnergy" {
		var row struct {
			DateKey string `json:"dateKey"`
		}
		if err := json.Unmarshal(doc, &row); err != nil || strings.TrimSpace(row.DateKey) == "" {
			if table == "activeEnergy" {
				return "", fmt.Errorf("active energy is missing dateKey")
			}
			return "", fmt.Errorf("weight is missing dateKey")
		}
		return row.DateKey, nil
	}
	var row struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(doc, &row); err != nil || strings.TrimSpace(row.ID) == "" {
		return "", fmt.Errorf("%s row is missing id", table)
	}
	return row.ID, nil
}

// PWA BODY_LIMITS.weightMin / weightMax (pounds).
const weightLbMin = 70
const weightLbMax = 700

// NormalizePut fills path-derived fields before DocID checks.
// For activeEnergy and weights, dateKey may be omitted (taken from the URL id) and
// updatedAt defaults to now (Unix ms) when missing.
func NormalizePut(table, id string, doc json.RawMessage, now func() int64) (json.RawMessage, error) {
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	switch table {
	case "activeEnergy":
		return normalizeActiveEnergyPut(id, doc, now)
	case "weights":
		return normalizeWeightPut(id, doc, now)
	default:
		return doc, nil
	}
}

func normalizeActiveEnergyPut(id string, doc json.RawMessage, now func() int64) (json.RawMessage, error) {
	if !dateKeyPath.MatchString(id) {
		return nil, fmt.Errorf("active energy id must be yyyy-MM-dd")
	}
	raw, err := parsePutObject(doc)
	if err != nil {
		return nil, err
	}
	kcalRaw, ok := raw["kcal"]
	if !ok || string(kcalRaw) == "null" {
		return nil, fmt.Errorf("active energy is missing kcal")
	}
	// Shortcuts/Health often send floats or Text; coerce and round to whole kcal.
	kcalNum, err := coerceJSONNumber(kcalRaw, "active energy kcal")
	if err != nil {
		return nil, err
	}
	raw["kcal"], _ = json.Marshal(int64(math.Round(kcalNum)))
	if err := stampDateKeyUpdatedAt(raw, id, now, "active energy"); err != nil {
		return nil, err
	}
	return json.Marshal(raw)
}

func normalizeWeightPut(id string, doc json.RawMessage, now func() int64) (json.RawMessage, error) {
	if !dateKeyPath.MatchString(id) {
		return nil, fmt.Errorf("weight id must be yyyy-MM-dd")
	}
	raw, err := parsePutObject(doc)
	if err != nil {
		return nil, err
	}
	poundsRaw, ok := raw["pounds"]
	if !ok || string(poundsRaw) == "null" {
		return nil, fmt.Errorf("weight is missing pounds")
	}
	// Shortcuts/Health often send floats or Text; coerce and round to 0.1 lb.
	poundsNum, err := coerceJSONNumber(poundsRaw, "weight pounds")
	if err != nil {
		return nil, err
	}
	rounded := math.Round(poundsNum*10) / 10
	if rounded < weightLbMin || rounded > weightLbMax {
		return nil, fmt.Errorf("weight pounds must be between %d and %d", weightLbMin, weightLbMax)
	}
	raw["pounds"], _ = json.Marshal(rounded)
	if err := stampDateKeyUpdatedAt(raw, id, now, "weight"); err != nil {
		return nil, err
	}
	return json.Marshal(raw)
}

func parsePutObject(doc json.RawMessage) (map[string]json.RawMessage, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(doc, &raw); err != nil {
		return nil, fmt.Errorf("invalid json")
	}
	return raw, nil
}

func coerceJSONNumber(raw json.RawMessage, label string) (float64, error) {
	var num float64
	if err := json.Unmarshal(raw, &num); err != nil {
		var asStr string
		if err := json.Unmarshal(raw, &asStr); err != nil {
			return 0, fmt.Errorf("%s must be a number", label)
		}
		asStr = strings.TrimSpace(asStr)
		n, err := strconv.ParseFloat(asStr, 64)
		if err != nil {
			return 0, fmt.Errorf("%s must be a number", label)
		}
		num = n
	}
	if math.IsNaN(num) || math.IsInf(num, 0) {
		return 0, fmt.Errorf("%s must be a number", label)
	}
	return num, nil
}

func stampDateKeyUpdatedAt(raw map[string]json.RawMessage, id string, now func() int64, label string) error {
	if dateRaw, ok := raw["dateKey"]; ok && string(dateRaw) != "null" {
		var dateKey string
		if err := json.Unmarshal(dateRaw, &dateKey); err != nil {
			return fmt.Errorf("%s dateKey must be a string", label)
		}
		dateKey = strings.TrimSpace(dateKey)
		if dateKey != "" && dateKey != id {
			return fmt.Errorf("id mismatch")
		}
	}
	raw["dateKey"], _ = json.Marshal(id)
	if updatedRaw, ok := raw["updatedAt"]; !ok || string(updatedRaw) == "null" {
		raw["updatedAt"], _ = json.Marshal(now())
	} else {
		var n float64
		if err := json.Unmarshal(updatedRaw, &n); err != nil || n <= 0 {
			raw["updatedAt"], _ = json.Marshal(now())
		}
	}
	return nil
}
