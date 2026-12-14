package logbook

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const validFlightMD = `---
date: 2025-03-14
departure: EGLF
arrival: EGLL
aircraft_type: C172
registration: G-ABCD
total: 1.2
dual: 1.0
pic: 0.2
night: 0.3
conditions:
  - ILS approach x2
  - stalling
remarks: Refresher circuit practice.
notes: Private note about the weather.
---

Longer free-text notes go here.
`

func mustParse(t *testing.T, md string) *Flight {
	t.Helper()
	f, err := ParseFlight("test.md", []byte(md))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	return f
}

func TestParseValid(t *testing.T) {
	f := mustParse(t, validFlightMD)
	if f.ID != "test" {
		t.Errorf("ID = %q, want test", f.ID)
	}
	if !f.Date.Equal(time.Date(2025, 3, 14, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("date = %v", f.Date)
	}
	if f.Total != 1.2 || f.Dual != 1.0 || f.Night != 0.3 {
		t.Errorf("times wrong: %+v", f)
	}
	if len(f.Conditions) != 2 || f.Conditions[0] != "ILS approach x2" {
		t.Errorf("conditions wrong: %v", f.Conditions)
	}
	if f.Remarks != "Refresher circuit practice." {
		t.Errorf("remarks wrong: %q", f.Remarks)
	}
	if f.Notes != "Private note about the weather." {
		t.Errorf("notes wrong: %q", f.Notes)
	}
}

func TestParseMissingFrontmatter(t *testing.T) {
	if _, err := ParseFlight("x.md", []byte("# just markdown\n")); err == nil {
		t.Fatal("expected error for missing frontmatter")
	}
}

func TestParseUnterminatedFrontmatter(t *testing.T) {
	if _, err := ParseFlight("x.md", []byte("---\ndate: 2025-01-01\n")); err == nil {
		t.Fatal("expected error for unterminated frontmatter")
	}
}

func TestValidateRequiredFields(t *testing.T) {
	f := &Flight{}
	err := f.Validate()
	if err == nil {
		t.Fatal("expected error for empty flight")
	}
	for _, want := range []string{"date", "departure", "arrival", "aircraft_type", "registration", "total"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error missing %q: %v", want, err)
		}
	}
}

func TestValidateFutureDate(t *testing.T) {
	f := &Flight{
		Date:         FlightDate{Time: time.Now().AddDate(0, 1, 0)},
		Departure:    "EGLF",
		Arrival:      "EGLL",
		AircraftType: "C172",
		Registration: "G-ABCD",
		Total:        1.0,
	}
	if err := f.Validate(); err == nil || !strings.Contains(err.Error(), "future") {
		t.Fatalf("expected future-date error, got %v", err)
	}
}

func TestValidateBreakdownConsistency(t *testing.T) {
	base := func() Flight {
		return Flight{
			Date:         FlightDate{Time: time.Now().AddDate(0, 0, -1)},
			Departure:    "EGLF",
			Arrival:      "EGLL",
			AircraftType: "C172",
			Registration: "G-ABCD",
			Total:        1.0,
		}
	}

	cases := []struct {
		name  string
		mut   func(*Flight)
		want  string
		noErr bool
	}{
		{"dual over total", func(f *Flight) { f.Dual = 1.5 }, "dual", false},
		{"pic over total", func(f *Flight) { f.PIC = 1.5 }, "pic", false},
		{"copilot over total", func(f *Flight) { f.Copilot = 1.5 }, "copilot", false},
		{"fi over total", func(f *Flight) { f.FI = 1.5 }, "fi", false},
		{"breakdown over total", func(f *Flight) { f.PIC = 0.6; f.Dual = 0.6 }, "pic+copilot+dual+fi", false},
		{"night over total", func(f *Flight) { f.Night = 1.2 }, "night", false},
		{"negative total", func(f *Flight) { f.Total = -1 }, "total", false},
		{"total over cap", func(f *Flight) { f.Total = 30 }, "cap", false},
		{"zero breakdown ok", func(f *Flight) {}, "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := base()
			tc.mut(&f)
			err := f.Validate()
			if tc.noErr {
				if err != nil {
					t.Fatalf("expected no error, got %v", err)
				}
				return
			}
			if err == nil {
				t.Fatal("expected error")
			}
			if tc.want != "" && !strings.Contains(err.Error(), tc.want) {
				t.Errorf("error %q missing %q", err, tc.want)
			}
		})
	}
}

func TestValidateLowercasePlaceWarning(t *testing.T) {
	f := &Flight{
		Date:         FlightDate{Time: time.Now().AddDate(0, 0, -1)},
		Departure:    "eglf",
		Arrival:      "EGLL",
		AircraftType: "C172",
		Registration: "G-ABCD",
		Total:        1.0,
	}
	err := f.Validate()
	if err == nil || !strings.Contains(err.Error(), "uppercase") {
		t.Fatalf("expected uppercase warning, got %v", err)
	}
}

func TestMarshalRoundTrip(t *testing.T) {
	f := mustParse(t, validFlightMD)
	data, err := f.MarshalFrontmatter()
	if err != nil {
		t.Fatal(err)
	}
	f2, err := ParseFlight("roundtrip.md", data)
	if err != nil {
		t.Fatalf("roundtrip parse failed: %v", err)
	}
	if f2.Total != f.Total || !f2.Date.Time.Equal(f.Date.Time) || len(f2.Conditions) != len(f.Conditions) {
		t.Errorf("roundtrip mismatch:\nold %+v\nnew %+v", f, f2)
	}
}

func TestFlightFilename(t *testing.T) {
	f := Flight{
		Date:         FlightDate{Time: time.Date(2025, 3, 14, 0, 0, 0, 0, time.UTC)},
		AircraftType: "C172",
		Registration: "G-ABCD",
		Departure:    "EGLF",
		Arrival:      "EGLL",
	}
	if got := FlightFilename(f); got != "2025-03-14-c172-g-abcd-eglf-egll.md" {
		t.Errorf("filename = %q", got)
	}
}

func TestStoreSaveAndLoadAll(t *testing.T) {
	dir := t.TempDir()
	store := NewStore(dir)

	f := Flight{
		Date:         FlightDate{Time: time.Date(2025, 3, 14, 0, 0, 0, 0, time.UTC)},
		Departure:    "EGLF",
		Arrival:      "EGLL",
		AircraftType: "C172",
		Registration: "G-ABCD",
		Total:        1.2,
		PIC:          1.2,
	}
	path, err := store.Save(&f)
	if err != nil {
		t.Fatal(err)
	}
	if path != "2025/2025-03-14-c172-g-abcd-eglf-egll.md" {
		t.Errorf("unexpected path %q", path)
	}
	if f.ID != "2025-03-14-c172-g-abcd-eglf-egll" {
		t.Errorf("unexpected ID %q", f.ID)
	}

	// File exists on disk with frontmatter.
	data, err := os.ReadFile(filepath.Join(dir, path))
	if err != nil {
		t.Fatal(err)
	}
	// yaml.v3 quotes date-like strings; only require the key to be present.
	if !strings.HasPrefix(string(data), "---\n") || !strings.Contains(string(data), "date:") {
		t.Errorf("unexpected file content:\n%s", data)
	}

	// LoadAll finds it.
	flights, errs := store.LoadAll()
	if len(errs) > 0 {
		t.Fatalf("load errors: %v", errs)
	}
	if len(flights) != 1 || flights[0].Total != 1.2 {
		t.Fatalf("unexpected flights: %+v", flights)
	}

	// Find works by ID.
	got, err := store.Find(f.ID)
	if err != nil || got.Registration != "G-ABCD" {
		t.Fatalf("find failed: %v %+v", err, got)
	}
	if _, err := store.Find("nope"); err == nil {
		t.Fatal("expected not-found error")
	}
}

func TestStoreSaveRejectsInvalid(t *testing.T) {
	store := NewStore(t.TempDir())
	f := Flight{Total: -5} // everything else empty
	if _, err := store.Save(&f); err == nil {
		t.Fatal("expected validation error")
	}
}

func TestLoadAllSortsDescending(t *testing.T) {
	dir := t.TempDir()
	write := func(name, date string) {
		md := "---\n" +
			"date: " + date + "\n" +
			"departure: EGLF\narrival: EGLL\n" +
			"aircraft_type: C172\nregistration: G-ABCD\ntotal: 1.0\n---\n"
		if err := os.WriteFile(filepath.Join(dir, name), []byte(md), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("old.md", "2024-01-01")
	write("new.md", "2025-06-01")
	write("mid.md", "2024-12-31")

	flights, errs := NewStore(dir).LoadAll()
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	if len(flights) != 3 {
		t.Fatalf("want 3 flights, got %d", len(flights))
	}
	if flights[0].ID != "new" || flights[1].ID != "mid" || flights[2].ID != "old" {
		t.Errorf("wrong order: %v %v %v", flights[0].ID, flights[1].ID, flights[2].ID)
	}
}

func TestLoadAllSkipsBrokenFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "broken.md"), []byte("no frontmatter"), 0o644); err != nil {
		t.Fatal(err)
	}
	write := func(name, date string) {
		md := "---\n" +
			"date: " + date + "\n" +
			"departure: EGLF\narrival: EGLL\n" +
			"aircraft_type: C172\nregistration: G-ABCD\ntotal: 1.0\n---\n"
		if err := os.WriteFile(filepath.Join(dir, name), []byte(md), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("good.md", "2025-01-01")

	flights, errs := NewStore(dir).LoadAll()
	if len(flights) != 1 {
		t.Errorf("want 1 valid flight, got %d", len(flights))
	}
	if len(errs) != 1 {
		t.Errorf("want 1 error for broken file, got %v", errs)
	}
}
