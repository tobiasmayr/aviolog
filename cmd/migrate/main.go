// Command migrate converts the EASA logbook Google Sheets CSV export into
// one markdown flight file per row under the flights directory.
//
// Column mapping (verified against the actual export):
//
//	0  Date (YYYY-MM-DD)      1  Departure        2  Departure time (z)
//	3  Arrival                4  Arrival time (z) 5  Aircraft type
//	6  Registration           7  Single-engine x   10 Total time (H:MM)
//	11 Name of PIC ("SELF" when solo, else instructor name)
//	12 T/O day                13 T/O night         14 LND day   15 LND night
//	16 Condition: night x     17 Condition: IFR x
//	18 Pilot function: PIC x  19 SPIC x  20 Co-Pilot x  21 Dual x  22 Instructor x  23 XC x
//	24 Remarks and endorsements   25 Private note
package main

import (
	"encoding/csv"
	"flag"
	"fmt"
	"log"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/tobiasmayr/aviolog/logbook"
)

var dateRE = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

func main() {
	in := flag.String("in", "FlightLog - Logbook.csv", "CSV export of the logbook sheet")
	out := flag.String("out", "flights", "flights directory (logbook repo root)")
	dryRun := flag.Bool("dry-run", false, "parse and validate without writing")
	flag.Parse()

	f, err := os.Open(*in)
	if err != nil {
		log.Fatal(err)
	}
	defer f.Close()

	rows, err := csv.NewReader(f).ReadAll()
	if err != nil {
		log.Fatal(err)
	}

	store := logbook.NewStore(*out)
	var (
		flights  []logbook.Flight
		skipped  int
		totalSec float64 // hours
		picHours float64
	)

	for _, row := range rows {
		if len(row) < 25 || !dateRE.MatchString(strings.TrimSpace(row[0])) {
			skipped++
			continue
		}
		flight, err := parseRow(row)
		if err != nil {
			log.Printf("skipping row %q: %v", row[0], err)
			skipped++
			continue
		}
		totalSec += flight.Total
		picHours += flight.PIC
		if *dryRun {
			flights = append(flights, *flight)
			continue
		}
		path, err := store.Save(flight)
		if err != nil {
			log.Fatalf("saving flight %s: %v", flight.Date.Format("2006-01-02"), err)
		}
		flights = append(flights, *flight)
		log.Printf("wrote %s", path)
	}

	fmt.Printf("\n%d flights migrated (%d rows skipped), %s total, %s PIC\n",
		len(flights), skipped, fmtHours(totalSec), fmtHours(picHours))
}

func fmtHours(h float64) string {
	total := int(h*60 + 0.5)
	return fmt.Sprintf("%d:%02d", total/60, total%60)
}

func parseRow(row []string) (*logbook.Flight, error) {
	cell := func(i int) string {
		if i < len(row) {
			return strings.TrimSpace(row[i])
		}
		return ""
	}
	mark := func(i int) bool { return strings.EqualFold(cell(i), "x") }

	date, err := time.Parse("2006-01-02", cell(0))
	if err != nil {
		return nil, err
	}
	total, err := parseHM(cell(10))
	if err != nil {
		return nil, fmt.Errorf("total time %q: %w", cell(10), err)
	}

	f := &logbook.Flight{
		Date:          logbook.FlightDate{Time: date},
		Departure:     strings.ToUpper(cell(1)),
		Arrival:       strings.ToUpper(cell(3)),
		AircraftType:  cell(5),
		Registration:  strings.ToUpper(cell(6)),
		Total:         total,
		DepartureTime: normalizeClock(cell(2)),
		ArrivalTime:   normalizeClock(cell(4)),
		Takeoffs:      atoiOr(cell(12), 0) + atoiOr(cell(13), 0),
		Landings:      atoiOr(cell(14), 0) + atoiOr(cell(15), 0),
	}

	// Pilot function marks -> time breakdown.
	name := cell(11)
	if mark(18) { // PIC
		f.PIC = total
		if strings.EqualFold(name, "SELF") || name == "" {
			f.Solo = total
		}
	}
	if mark(21) { // Dual
		f.Dual = total
	}
	if name != "" && !strings.EqualFold(name, "SELF") {
		f.Instructor = name
	}
	if mark(16) { // night condition (no separate night time recorded)
		f.Night = total
	}

	var conditions []string
	if mark(17) {
		conditions = append(conditions, "IFR")
	}
	if mark(23) {
		conditions = append(conditions, "XC")
	}
	if len(conditions) > 0 {
		f.Conditions = conditions
	}

	// Remarks: combine public remarks and private note.
	var remarks []string
	if r := cell(24); r != "" {
		remarks = append(remarks, r)
	}
	if r := cell(25); r != "" {
		remarks = append(remarks, r)
	}
	f.Remarks = strings.Join(remarks, " | ")

	return f, nil
}

// parseHM parses "H:MM" logbook time into decimal hours, rounded to 3
// decimals (0.001 h = 3.6 s; keeps logbook-wide sums within a minute of the
// sheet's own totals).
func parseHM(s string) (float64, error) {
	parts := strings.Split(s, ":")
	if len(parts) != 2 {
		return 0, fmt.Errorf("want H:MM")
	}
	h, err1 := strconv.ParseFloat(parts[0], 64)
	m, err2 := strconv.ParseFloat(parts[1], 64)
	if err1 != nil || err2 != nil || m >= 60 {
		return 0, fmt.Errorf("want H:MM")
	}
	return float64(int((h+m/60)*1000+0.5)) / 1000, nil
}

// normalizeClock turns "0625" or "14:58" into "06:25" / "14:58".
func normalizeClock(s string) string {
	if s == "" {
		return ""
	}
	if strings.Contains(s, ":") {
		return s
	}
	if len(s) == 3 || len(s) == 4 {
		return s[:len(s)-2] + ":" + s[len(s)-2:]
	}
	return s
}

func atoiOr(s string, def int) int {
	if s == "" {
		return def
	}
	n, err := strconv.Atoi(s)
	if err != nil {
		return def
	}
	return n
}
