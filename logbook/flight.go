package logbook

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// FlightDate is a date in plain 2006-01-02 form, as used in flight files
// (yaml.v3's default time.Time handling would demand RFC3339).
type FlightDate struct{ time.Time }

func (d *FlightDate) UnmarshalYAML(value *yaml.Node) error {
	var s string
	if err := value.Decode(&s); err != nil {
		return err
	}
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return fmt.Errorf("invalid date %q (want YYYY-MM-DD)", s)
	}
	d.Time = t
	return nil
}

func (d FlightDate) MarshalYAML() (any, error) {
	// yaml.v3 quotes date-like strings on output ("2025-03-14"); that is fine,
	// UnmarshalYAML accepts both quoted and unquoted.
	return d.Format("2006-01-02"), nil
}

func (d *FlightDate) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return fmt.Errorf("invalid date %q (want YYYY-MM-DD)", s)
	}
	d.Time = t
	return nil
}

func (d FlightDate) MarshalJSON() ([]byte, error) {
	return json.Marshal(d.Format("2006-01-02"))
}

// Flight is a single logbook entry. Fields follow EASA Part-FCL AMC1 FCL.050
// (details of each flight + other conditions). Times are decimal hours.
type Flight struct {
	Date                FlightDate `yaml:"date" json:"date"`
	Departure           string     `yaml:"departure" json:"departure"`
	Arrival             string     `yaml:"arrival" json:"arrival"`
	AircraftType        string     `yaml:"aircraft_type" json:"aircraft_type"`
	Registration        string     `yaml:"registration" json:"registration"`
	Total               float64    `yaml:"total" json:"total"`
	PIC                 float64    `yaml:"pic,omitempty" json:"pic,omitempty"`
	Copilot             float64    `yaml:"copilot,omitempty" json:"copilot,omitempty"`
	Dual                float64    `yaml:"dual,omitempty" json:"dual,omitempty"`
	FI                  float64    `yaml:"fi,omitempty" json:"fi,omitempty"`
	Night               float64    `yaml:"night,omitempty" json:"night,omitempty"`
	InstrumentActual    float64    `yaml:"instrument_actual,omitempty" json:"instrument_actual,omitempty"`
	InstrumentSimulated float64    `yaml:"instrument_simulated,omitempty" json:"instrument_simulated,omitempty"`
	Conditions          []string   `yaml:"conditions,omitempty" json:"conditions,omitempty"`
	Remarks             string     `yaml:"remarks,omitempty" json:"remarks,omitempty"`
	Notes               string     `yaml:"notes,omitempty" json:"notes,omitempty"` // private notes, never pushed to the logbook sheet

	// Optional extras preserved from the original logbook sheet.
	DepartureTime string `yaml:"departure_time,omitempty" json:"departure_time,omitempty"` // HH:MM (z)
	ArrivalTime   string `yaml:"arrival_time,omitempty" json:"arrival_time,omitempty"`     // HH:MM (z)
	Takeoffs      int    `yaml:"takeoffs,omitempty" json:"takeoffs,omitempty"`
	Landings      int    `yaml:"landings,omitempty" json:"landings,omitempty"`
	Instructor    string `yaml:"instructor,omitempty" json:"instructor,omitempty"`

	// Derived, not part of the markdown.
	ID   string `yaml:"-" json:"id,omitempty"`   // filename without extension
	Path string `yaml:"-" json:"path,omitempty"` // path relative to the flights root
}

const (
	frontmatterDelimiter = "---"
	timeTolerance        = 0.05 // hours; rounding slack for breakdown sums
	maxFlightHours       = 24.0
)

var clockRE = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)

// ParseFlight parses a markdown file with YAML frontmatter into a Flight.
// Everything after the closing frontmatter delimiter is ignored here (the body
// is free text and handled by the client).
func ParseFlight(path string, data []byte) (*Flight, error) {
	fm, _, err := splitFrontmatter(data)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	f := &Flight{}
	if err := yaml.Unmarshal(fm, &f); err != nil {
		return nil, fmt.Errorf("%s: invalid frontmatter: %w", path, err)
	}
	f.ID = strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	if err := f.Validate(); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return f, nil
}

// splitFrontmatter splits data at the --- delimiters and returns the YAML block.
func splitFrontmatter(data []byte) (yamlBlock []byte, body []byte, err error) {
	lines := bytes.Split(data, []byte("\n"))
	if len(lines) < 2 || strings.TrimSpace(string(lines[0])) != frontmatterDelimiter {
		return nil, nil, errors.New("missing frontmatter (file must start with ---)")
	}
	for i := 1; i < len(lines); i++ {
		if strings.TrimSpace(string(lines[i])) == frontmatterDelimiter {
			return bytes.Join(lines[1:i], []byte("\n")), bytes.Join(lines[i+1:], []byte("\n")), nil
		}
	}
	return nil, nil, errors.New("unterminated frontmatter (missing closing ---)")
}

// Validate enforces the AMC1 FCL.050 required fields and basic sanity rules.
func (f *Flight) Validate() error {
	var errs []string
	add := func(format string, args ...any) {
		errs = append(errs, fmt.Sprintf(format, args...))
	}

	if f.Date.IsZero() {
		add("date is required")
	} else if f.Date.After(time.Now().AddDate(0, 0, 1)) {
		add("date is in the future")
	}

	checkPlace := func(name, v string) {
		if v == "" {
			add("%s is required", name)
			return
		}
		if len(v) < 2 || len(v) > 10 {
			add("%s %q must be 2-10 characters", name, v)
			return
		}
		if v != strings.ToUpper(v) {
			add("%s %q should be uppercase (ICAO)", name, v)
		}
	}
	checkPlace("departure", f.Departure)
	checkPlace("arrival", f.Arrival)

	if f.AircraftType == "" {
		add("aircraft_type is required")
	}
	if f.Registration == "" {
		add("registration is required")
	}

	if f.Total <= 0 {
		add("total must be > 0")
	} else if f.Total > maxFlightHours {
		add("total %.2f h exceeds %.0f h cap", f.Total, maxFlightHours)
	}

	checkNonNeg := func(name string, v float64) bool {
		if v < 0 {
			add("%s must not be negative", name)
			return false
		}
		return true
	}
	if checkNonNeg("pic", f.PIC) && f.Total > 0 && f.PIC > f.Total+timeTolerance {
		add("pic %.2f h exceeds total %.2f h", f.PIC, f.Total)
	}
	if checkNonNeg("copilot", f.Copilot) && f.Total > 0 && f.Copilot > f.Total+timeTolerance {
		add("copilot %.2f h exceeds total %.2f h", f.Copilot, f.Total)
	}
	if checkNonNeg("dual", f.Dual) && f.Total > 0 && f.Dual > f.Total+timeTolerance {
		add("dual %.2f h exceeds total %.2f h", f.Dual, f.Total)
	}
	if checkNonNeg("fi", f.FI) && f.Total > 0 && f.FI > f.Total+timeTolerance {
		add("fi %.2f h exceeds total %.2f h", f.FI, f.Total)
	}
	// pilot function times must sum to total (AMC1 FCL.050).
	if f.Total > 0 && f.PIC+f.Copilot+f.Dual+f.FI > f.Total+timeTolerance {
		add("pic+copilot+dual+fi %.2f h exceeds total %.2f h",
			f.PIC+f.Copilot+f.Dual+f.FI, f.Total)
	}
	if checkNonNeg("night", f.Night) && f.Total > 0 && f.Night > f.Total+timeTolerance {
		add("night %.2f h exceeds total %.2f h", f.Night, f.Total)
	}
	if checkNonNeg("instrument_actual", f.InstrumentActual) &&
		f.Total > 0 && f.InstrumentActual > f.Total+timeTolerance {
		add("instrument_actual %.2f h exceeds total %.2f h", f.InstrumentActual, f.Total)
	}
	if checkNonNeg("instrument_simulated", f.InstrumentSimulated) &&
		f.Total > 0 && f.InstrumentSimulated > f.Total+timeTolerance {
		add("instrument_simulated %.2f h exceeds total %.2f h", f.InstrumentSimulated, f.Total)
	}

	checkClock := func(name, v string) {
		if v != "" && !clockRE.MatchString(v) {
			add("%s %q must be HH:MM (24h, zulu)", name, v)
		}
	}
	checkClock("departure_time", f.DepartureTime)
	checkClock("arrival_time", f.ArrivalTime)

	if f.Takeoffs < 0 {
		add("takeoffs must not be negative")
	}
	if f.Landings < 0 {
		add("landings must not be negative")
	}

	if len(errs) > 0 {
		return errors.New(strings.Join(errs, "; "))
	}
	return nil
}

// MarshalFrontmatter renders the flight as markdown with YAML frontmatter.
func (f *Flight) MarshalFrontmatter() ([]byte, error) {
	yamlData, err := yaml.Marshal(f) // ID/Path are yaml:"-", excluded
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	buf.WriteString(frontmatterDelimiter + "\n")
	buf.Write(yamlData)
	buf.WriteString(frontmatterDelimiter + "\n")
	return buf.Bytes(), nil
}
