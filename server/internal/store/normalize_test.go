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

func TestNormalizePutWeightFillsDefaults(t *testing.T) {
	got, err := NormalizePut("weights", "2026-03-04", json.RawMessage(`{"pounds":180.24}`), func() int64 { return 1710000000000 })
	if err != nil {
		t.Fatal(err)
	}
	var row struct {
		DateKey   string  `json:"dateKey"`
		Pounds    float64 `json:"pounds"`
		UpdatedAt int64   `json:"updatedAt"`
	}
	if err := json.Unmarshal(got, &row); err != nil {
		t.Fatal(err)
	}
	if row.DateKey != "2026-03-04" || row.Pounds != 180.2 || row.UpdatedAt != 1710000000000 {
		t.Fatalf("%+v", row)
	}
}

func TestNormalizePutWeightRejectsDateMismatch(t *testing.T) {
	_, err := NormalizePut("weights", "2026-03-04", json.RawMessage(`{"dateKey":"2026-01-01","pounds":180}`), nil)
	if err == nil || err.Error() != "id mismatch" {
		t.Fatalf("err=%v", err)
	}
}

func TestNormalizePutWeightRequiresPounds(t *testing.T) {
	_, err := NormalizePut("weights", "2026-03-04", json.RawMessage(`{}`), nil)
	if err == nil {
		t.Fatal("expected error")
	}
}

func TestNormalizePutWeightCoercesStringPounds(t *testing.T) {
	got, err := NormalizePut("weights", "2026-03-04", json.RawMessage(`{"pounds":"180.25"}`), func() int64 { return 1 })
	if err != nil {
		t.Fatal(err)
	}
	var row struct {
		Pounds float64 `json:"pounds"`
	}
	if err := json.Unmarshal(got, &row); err != nil {
		t.Fatal(err)
	}
	if row.Pounds != 180.3 {
		t.Fatalf("%+v", row)
	}
}

func TestNormalizePutWeightRoundsHealthFloat(t *testing.T) {
	got, err := NormalizePut("weights", "2026-12-04", json.RawMessage(`{"pounds":180.2499999999945}`), func() int64 { return 1 })
	if err != nil {
		t.Fatal(err)
	}
	var row struct {
		Pounds float64 `json:"pounds"`
	}
	if err := json.Unmarshal(got, &row); err != nil {
		t.Fatal(err)
	}
	if row.Pounds != 180.2 {
		t.Fatalf("%+v", row)
	}
}

func TestNormalizePutWeightRejectsOutOfRange(t *testing.T) {
	for _, body := range []string{`{"pounds":69.9}`, `{"pounds":700.1}`} {
		_, err := NormalizePut("weights", "2026-03-04", json.RawMessage(body), nil)
		if err == nil || err.Error() != "weight pounds must be between 70 and 700" {
			t.Fatalf("body=%s err=%v", body, err)
		}
	}
}

func TestNormalizePutWeightRejectsMalformedDateKey(t *testing.T) {
	body := json.RawMessage(`{"pounds":180}`)
	for _, id := range []string{"2026-12-338", "2026-12-4", "2026-12-04T00:00:00", "", "not-a-date"} {
		_, err := NormalizePut("weights", id, body, nil)
		if err == nil || err.Error() != "weight id must be yyyy-MM-dd" {
			t.Fatalf("id=%q err=%v", id, err)
		}
	}
	if _, err := NormalizePut("weights", "2026-12-04", body, func() int64 { return 1 }); err != nil {
		t.Fatal(err)
	}
}
