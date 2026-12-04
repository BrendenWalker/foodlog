package store

import (
	"encoding/json"
	"testing"
)

func TestNormalizePutActiveEnergyFillsDefaults(t *testing.T) {
	got, err := NormalizePut("activeEnergy", "2026-03-04", json.RawMessage(`{"kcal":350.7}`), func() int64 { return 1710000000000 })
	if err != nil {
		t.Fatal(err)
	}
	var row struct {
		DateKey   string  `json:"dateKey"`
		Kcal      float64 `json:"kcal"`
		UpdatedAt int64   `json:"updatedAt"`
	}
	if err := json.Unmarshal(got, &row); err != nil {
		t.Fatal(err)
	}
	if row.DateKey != "2026-03-04" || row.Kcal != 351 || row.UpdatedAt != 1710000000000 {
		t.Fatalf("%+v", row)
	}
}

func TestNormalizePutActiveEnergyRejectsDateMismatch(t *testing.T) {
	_, err := NormalizePut("activeEnergy", "2026-03-04", json.RawMessage(`{"dateKey":"2026-01-01","kcal":1}`), nil)
	if err == nil || err.Error() != "id mismatch" {
		t.Fatalf("err=%v", err)
	}
}

func TestNormalizePutActiveEnergyRequiresKcal(t *testing.T) {
	_, err := NormalizePut("activeEnergy", "2026-03-04", json.RawMessage(`{}`), nil)
	if err == nil {
		t.Fatal("expected error")
	}
}

func TestNormalizePutActiveEnergyCoercesStringKcal(t *testing.T) {
	got, err := NormalizePut("activeEnergy", "2026-03-04", json.RawMessage(`{"kcal":"350.4"}`), func() int64 { return 1 })
	if err != nil {
		t.Fatal(err)
	}
	var row struct {
		Kcal float64 `json:"kcal"`
	}
	if err := json.Unmarshal(got, &row); err != nil {
		t.Fatal(err)
	}
	if row.Kcal != 350 {
		t.Fatalf("%+v", row)
	}
}

func TestNormalizePutActiveEnergyRoundsHealthFloat(t *testing.T) {
	got, err := NormalizePut("activeEnergy", "2026-12-04", json.RawMessage(`{"kcal":522.1489999999945}`), func() int64 { return 1 })
	if err != nil {
		t.Fatal(err)
	}
	var row struct {
		Kcal float64 `json:"kcal"`
	}
	if err := json.Unmarshal(got, &row); err != nil {
		t.Fatal(err)
	}
	if row.Kcal != 522 {
		t.Fatalf("%+v", row)
	}
}

func TestNormalizePutLeavesOtherTablesAlone(t *testing.T) {
	in := json.RawMessage(`{"id":"f1","name":"Apple"}`)
	got, err := NormalizePut("foods", "f1", in, nil)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(in) {
		t.Fatalf("%s", got)
	}
}

func TestNormalizePutActiveEnergyRejectsMalformedDateKey(t *testing.T) {
	body := json.RawMessage(`{"kcal":1}`)
	for _, id := range []string{"2026-12-338", "2026-12-4", "2026-12-04T00:00:00", "", "not-a-date"} {
		_, err := NormalizePut("activeEnergy", id, body, nil)
		if err == nil || err.Error() != "active energy id must be yyyy-MM-dd" {
			t.Fatalf("id=%q err=%v", id, err)
		}
	}
	if _, err := NormalizePut("activeEnergy", "2026-12-04", body, func() int64 { return 1 }); err != nil {
		t.Fatal(err)
	}
}
