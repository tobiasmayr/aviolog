package logbook

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Store reads and writes flight markdown files under a root directory.
type Store struct {
	Root string // flights/ directory
}

func NewStore(root string) *Store { return &Store{Root: root} }

// LoadAll returns every valid flight, sorted by date descending (newest first).
// Files that fail to parse or validate are reported in Errors and skipped, so
// one bad file cannot take the whole logbook offline.
func (s *Store) LoadAll() (flights []Flight, errs []error) {
	err := filepath.WalkDir(s.Root, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".md") {
			return err
		}
		if strings.EqualFold(d.Name(), "README.md") {
			return nil // repo docs, not flights
		}
		data, err := os.ReadFile(path)
		if err != nil {
			errs = append(errs, err)
			return nil
		}
		f, err := ParseFlight(path, data)
		if err != nil {
			errs = append(errs, err)
			return nil
		}
		rel, err := filepath.Rel(s.Root, path)
		if err != nil {
			return err
		}
		f.Path = filepath.ToSlash(rel)
		flights = append(flights, *f)
		return nil
	})
	if err != nil {
		errs = append(errs, err)
		return nil, errs
	}
	sort.Slice(flights, func(i, j int) bool {
		if !flights[i].Date.Time.Equal(flights[j].Date.Time) {
			return flights[i].Date.Time.After(flights[j].Date.Time)
		}
		// Same day: ascending ID keeps the day's original order (the -2
		// suffix sorts after the first leg, so leg 1 comes first).
		return flights[i].ID < flights[j].ID
	})
	return flights, errs
}

// Find returns the flight with the given ID (filename without extension).
func (s *Store) Find(id string) (*Flight, error) {
	flights, _ := s.LoadAll()
	for i := range flights {
		if flights[i].ID == id {
			return &flights[i], nil
		}
	}
	return nil, fmt.Errorf("flight %q not found", id)
}

// Save validates the flight, renders it, and writes it under the store root.
// Returns the path relative to the root. Does not touch git — callers decide
// when to commit (see milestone 2).
func (s *Store) Save(f *Flight) (string, error) {
	if err := f.Validate(); err != nil {
		return "", err
	}
	data, err := f.MarshalFrontmatter()
	if err != nil {
		return "", err
	}
	yearDir := filepath.Join(s.Root, f.Date.Format("2006"))
	if err := os.MkdirAll(yearDir, 0o755); err != nil {
		return "", err
	}
	// Disambiguate identical filenames (same day/route/aircraft, e.g. two
	// legs on one day): append -2, -3, …
	name := FlightFilename(*f)
	path := filepath.Join(yearDir, name)
	for i := 2; fileExists(path); i++ {
		path = filepath.Join(yearDir, strings.TrimSuffix(name, ".md")+fmt.Sprintf("-%d.md", i))
	}
	f.ID = strings.TrimSuffix(filepath.Base(path), ".md")
	if err := os.WriteFile(path, data, 0o644); err != nil {
		return "", err
	}
	rel, err := filepath.Rel(s.Root, path)
	if err != nil {
		return "", err
	}
	f.Path = filepath.ToSlash(rel)
	return f.Path, nil
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// FlightFilename builds a conventional filename: <date>-<type>-<registration>-<dep>-<arr>.md
func FlightFilename(f Flight) string {
	slug := func(s string) string {
		s = strings.ToLower(strings.ReplaceAll(s, " ", "-"))
		var b strings.Builder
		for _, r := range s {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
				b.WriteRune(r)
			}
		}
		return b.String()
	}
	return fmt.Sprintf("%s-%s-%s-%s-%s.md",
		f.Date.Format("2006-01-02"),
		slug(f.AircraftType),
		slug(f.Registration),
		slug(f.Departure),
		slug(f.Arrival),
	)
}
