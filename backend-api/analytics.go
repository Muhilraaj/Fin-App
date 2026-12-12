package main

import (
	azcosmosapi "api/azcosmos-api"
	"api/cosmosconfig"
	"context"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/data/azcosmos"
	"github.com/gin-gonic/gin"
)

// All monetary fields are in paise, rounded per transaction as in Monthly Tally.
type cashFlow struct {
	Income   float64 `json:"income"`
	Expenses float64 `json:"expenses"`
	Count    int     `json:"count"`
}

type analyticsPeriod struct {
	Start  string     `json:"start"`
	End    string     `json:"end"` // inclusive, in IST
	Series []cashFlow `json:"series"`
	cashFlow
}

type categoryGroups map[string]*categoryTotals

type categoryAmounts struct {
	Current  float64 `json:"current"`
	Previous float64 `json:"previous"`
	Count    int     `json:"count"`
	// The magnitude of negative entries in the selected period, before netting.
	Credits float64 `json:"credits,omitempty"`
}

type categoryTotals struct {
	categoryAmounts
	Direct  *categoryAmounts `json:"direct,omitempty"`
	Details categoryGroups   `json:"details,omitempty"`
}

func (a *categoryAmounts) add(amount float64, previous bool) {
	if previous {
		a.Previous += amount
		return
	}
	a.Current += amount
	a.Count++
	if amount < 0 {
		a.Credits -= amount
	}
}

func (groups categoryGroups) record(path []string, amount float64, previous bool) {
	for i, name := range path {
		group, existed := groups[name]
		if !existed {
			group = &categoryTotals{}
			groups[name] = group
		}
		// A former leaf can acquire children in either period. Preserve its
		// existing postings before the first child contributes to the total.
		if i < len(path)-1 && group.Details == nil {
			if existed {
				direct := group.categoryAmounts
				group.Direct = &direct
			}
			group.Details = make(categoryGroups)
		}
		if i == len(path)-1 && group.Details != nil {
			if group.Direct == nil {
				group.Direct = &categoryAmounts{}
			}
			group.Direct.add(amount, previous)
		}
		group.add(amount, previous)
		groups = group.Details
	}
}

type analyticsReport struct {
	Current  analyticsPeriod `json:"current"`
	Previous analyticsPeriod `json:"previous"`
	Spending categoryGroups  `json:"spending"`
	Sources  categoryGroups  `json:"sources"`
}

func newAnalyticsReport(period, date string, now time.Time) *analyticsReport {
	now = now.In(transactionLocation)
	layout := "2006"
	if period == "monthly" {
		layout = "2006-01"
	}
	start, err := time.ParseInLocation(layout, date, transactionLocation)
	if err != nil || start.Year() < 1900 || start.After(now) {
		return nil
	}
	var previous time.Time
	var endOf func(time.Time) time.Time
	switch period {
	case "monthly":
		previous = start.AddDate(0, -1, 0)
		endOf = func(first time.Time) time.Time {
			last := first.AddDate(0, 1, -1)
			if start.Year() == now.Year() && start.Month() == now.Month() && now.Day() < last.Day() {
				return first.AddDate(0, 0, now.Day()-1)
			}
			return last
		}
	case "ytd":
		previous = start.AddDate(-1, 0, 0)
		endOf = func(first time.Time) time.Time {
			// A Feb 29 cutoff becomes Feb 28 in a non-leap comparison year.
			end := time.Date(first.Year(), now.Month(), now.Day(), 0, 0, 0, 0, transactionLocation)
			if end.Month() != now.Month() {
				return end.AddDate(0, 0, -1)
			}
			return end
		}
	case "yearly":
		if start.Year() == now.Year() {
			return nil // Only completed calendar years. Use YTD for the current year.
		}
		previous = start.AddDate(-1, 0, 0)
		endOf = func(first time.Time) time.Time { return first.AddDate(1, 0, -1) }
	default:
		return nil
	}

	makePeriod := func(first time.Time) analyticsPeriod {
		end := endOf(first)
		size := int(end.Month())
		if period == "monthly" {
			size = end.Day()
		}
		return analyticsPeriod{Start: first.Format(time.DateOnly), End: end.Format(time.DateOnly), Series: make([]cashFlow, size)}
	}
	return &analyticsReport{
		Current:  makePeriod(start),
		Previous: makePeriod(previous),
		Spending: make(categoryGroups),
		Sources:  make(categoryGroups),
	}
}

func getAnalytics(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if !requireAuth(c) {
		return
	}
	period := c.Query("period")
	report := newAnalyticsReport(period, c.Query("date"), time.Now())
	if report == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Choose a valid month, year to date or completed year."})
		return
	}
	ctx := c.Request.Context()
	for _, field := range []string{"Income", "Expense"} {
		if err := report.load(ctx, field, period == "monthly"); err != nil {
			log.Printf("analytics %s query: %v", field, err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not load analytics."})
			return
		}
	}
	c.JSON(http.StatusOK, report)
}

func (r *analyticsReport) load(ctx context.Context, field string, daily bool) error {
	container, labels, categories := cosmosconfig.ExpenseContainer(), cosmosconfig.LabelContainer(), r.Spending
	if field == "Income" {
		container, labels, categories = cosmosconfig.IncomeContainer(), cosmosconfig.IncomeLabelContainer(), r.Sources
	}
	names := make(map[string][]string)
	err := azcosmosapi.ForEachItem(ctx, cosmosconfig.DimDatabase(), labels, "SELECT c.id, c.L1, c.L2, c.L3 FROM c", nil, func(row struct{ ID, L1, L2, L3 string }) {
		for _, label := range []string{row.L1, row.L2, row.L3} {
			if name := strings.TrimSpace(label); name != "" {
				names[row.ID] = append(names[row.ID], name)
			}
		}
	})
	if err != nil {
		return err
	}

	// Bound both ranges independently so a partial YTD skips the unused months.
	query := "SELECT c.Timestamp, c.Label_key, c." + field + " FROM c WHERE " +
		"((c.Timestamp >= @start AND c.Timestamp < @end) OR (c.Timestamp >= @prevStart AND c.Timestamp < @prevEnd))"
	if field == "Expense" {
		// Apply to both periods. Ordinary expenses and asset purchases omit Custom.
		query += " AND (NOT IS_DEFINED(c.Custom) OR IS_NULL(c.Custom) OR c.Custom != 'Construction')"
	}
	nextDay := func(date string) string {
		day, _ := time.Parse(time.DateOnly, date)
		return day.AddDate(0, 0, 1).Format(time.DateOnly)
	}
	params := []azcosmos.QueryParameter{
		{Name: "@start", Value: r.Current.Start}, {Name: "@end", Value: nextDay(r.Current.End)},
		{Name: "@prevStart", Value: r.Previous.Start}, {Name: "@prevEnd", Value: nextDay(r.Previous.End)},
	}
	return azcosmosapi.ForEachItem(ctx, cosmosconfig.FactDatabase(), container, query, params, func(row map[string]interface{}) {
		timestamp, _ := row["Timestamp"].(string)
		if len(timestamp) < len(time.DateOnly) {
			return
		}
		date := timestamp[:len(time.DateOnly)]
		amount := addTransactionPaise(0, row[field])
		add := func(flow *cashFlow) {
			flow.Count++
			if field == "Income" {
				flow.Income += amount
			} else {
				flow.Expenses += amount
			}
		}
		period := &r.Current
		if date < r.Current.Start {
			period = &r.Previous
		}
		day, err := time.Parse(time.DateOnly, date)
		if err != nil || date < period.Start || date > period.End {
			return
		}
		index := int(day.Month()) - 1
		if daily {
			index = day.Day() - 1
		}
		add(&period.cashFlow)
		add(&period.Series[index])
		key, _ := row["Label_key"].(string)
		path := names[key]
		if len(path) == 0 {
			path = []string{"Uncategorised"}
		}
		categories.record(path, amount, period == &r.Previous)
	})
}
