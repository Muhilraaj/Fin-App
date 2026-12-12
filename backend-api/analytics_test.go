package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestAnalyticsPeriods(t *testing.T) {
	for _, tc := range []struct {
		period, date, now, start, end, previousStart, previousEnd string
		buckets                                                   int
	}{
		{"monthly", "2026-01", "2025-12-31T19:00:00Z", "2026-01-01", "2026-01-01", "2025-12-01", "2025-12-01", 1},
		{"monthly", "2024-03", "2024-03-30T03:00:00Z", "2024-03-01", "2024-03-30", "2024-02-01", "2024-02-29", 30},
		{"monthly", "2024-02", "2025-01-02T03:00:00Z", "2024-02-01", "2024-02-29", "2024-01-01", "2024-01-31", 29},
		{"ytd", "2024", "2024-02-29T10:00:00Z", "2024-01-01", "2024-02-29", "2023-01-01", "2023-02-28", 2},
		{"ytd", "2023", "2026-06-15T03:00:00Z", "2023-01-01", "2023-06-15", "2022-01-01", "2022-06-15", 6},
		{"yearly", "2025", "2026-03-08T03:00:00Z", "2025-01-01", "2025-12-31", "2024-01-01", "2024-12-31", 12},
	} {
		now, _ := time.Parse(time.RFC3339, tc.now)
		r := newAnalyticsReport(tc.period, tc.date, now)
		if r == nil || r.Current.Start != tc.start || r.Current.End != tc.end || r.Previous.Start != tc.previousStart || r.Previous.End != tc.previousEnd || len(r.Current.Series) != tc.buckets {
			t.Errorf("%+v returned %+v", tc, r)
		}
	}
}

func TestAnalyticsDirectPostingsAndCredits(t *testing.T) {
	for _, parentFirst := range []bool{true, false} {
		groups := make(categoryGroups)
		parent := []string{"Home", "Utilities"}
		child := []string{"Home", "Utilities", "Power"}
		addParent := func() {
			groups.record(parent, 3000, false)
			groups.record(parent, -1000, false)
			groups.record(parent, 900, true)
		}
		if parentFirst {
			addParent()
		}
		groups.record(child, 500, false)
		groups.record(child, -200, false)
		groups.record(child, -400, true)
		if !parentFirst {
			addParent()
		}
		utilities := groups["Home"].Details["Utilities"]
		if utilities.Direct == nil || *utilities.Direct != (categoryAmounts{Current: 2000, Previous: 900, Count: 2, Credits: 1000}) {
			t.Fatalf("parentFirst=%v direct postings = %+v", parentFirst, utilities.Direct)
		}
		want := categoryAmounts{Current: 2300, Previous: 500, Count: 4, Credits: 1200}
		if utilities.categoryAmounts != want || groups["Home"].categoryAmounts != want ||
			groups["Home"].Direct != nil || utilities.Details["Power"].Direct != nil {
			t.Fatalf("parentFirst=%v incorrect nested totals: %+v", parentFirst, utilities)
		}
	}
}

func TestAnalyticsEndpoint(t *testing.T) {
	router := gin.New()
	router.GET("/api/analytics", getAnalytics)
	get := func(params, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/analytics?"+params, nil)
		if token != "" {
			req.AddCookie(&http.Cookie{Name: "token", Value: token})
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		return response
	}
	const params = "period=yearly&date=2024"
	if get(params, "").Code != http.StatusUnauthorized {
		t.Fatal("analytics must require a session")
	}
	token := transactionTestToken(t)
	for _, invalid := range []string{"period=monthly&date=2024-13", "period=ytd&date=9999", "period=yearly&date=9999", "period=other&date=2024"} {
		if get(invalid, token).Code != http.StatusBadRequest {
			t.Errorf("accepted invalid query %s", invalid)
		}
	}
	t.Setenv("Cosmos_DB_Income_Label_Container", "Sources")
	t.Setenv("Cosmos_DB_Label_Container", "Labels")
	t.Setenv("Cosmos_DB_Income_Container", "Income")
	t.Setenv("Cosmos_DB_Expense_Container", "Expenses")
	t.Setenv("Cosmos_DB_Fact_Database", "Fact")
	t.Setenv("Cosmos_DB_Dim_Database", "DIM")
	const ranges = " FROM c WHERE ((c.Timestamp >= @start AND c.Timestamp < @end) OR (c.Timestamp >= @prevStart AND c.Timestamp < @prevEnd))"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		var query transactionTestQuery
		if err := json.NewDecoder(req.Body).Decode(&query); err != nil || req.Header.Get("Content-Type") != "application/query+json" {
			t.Errorf("expected a read-only query: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch req.URL.Path {
		case "/dbs/DIM/colls/Sources/docs":
			fmt.Fprint(w, `{"Documents":[{"id":"1","L1":"Salary"}]}`)
		case "/dbs/DIM/colls/Labels/docs":
			fmt.Fprint(w, `{"Documents":[{"id":"1","L1":"Home","L2":"Rent","L3":"Flat"},{"id":"2","L1":"Home"}]}`)
		case "/dbs/Fact/colls/Income/docs":
			if query.Query != "SELECT c.Timestamp, c.Label_key, c.Income"+ranges {
				t.Errorf("income should be filtered only by date: %s", query.Query)
			}
			want := []transactionTestParameter{{"@start", "2024-01-01"}, {"@end", "2025-01-01"}, {"@prevStart", "2023-01-01"}, {"@prevEnd", "2024-01-01"}}
			if !reflect.DeepEqual(query.Parameters, want) {
				t.Errorf("wrong date bounds: %+v", query.Parameters)
			}
			fmt.Fprint(w, `{"Documents":[{"Timestamp":"2024-01-01 00:00:00","Label_key":"1","Income":"100.50"},{"Timestamp":"2023-12-31 23:59:59","Label_key":"1","Income":75}]}`)
		case "/dbs/Fact/colls/Expenses/docs":
			const withoutConstruction = " AND (NOT IS_DEFINED(c.Custom) OR IS_NULL(c.Custom) OR c.Custom != 'Construction')"
			if query.Query != "SELECT c.Timestamp, c.Label_key, c.Expense"+ranges+withoutConstruction {
				t.Errorf("construction must be excluded from both expense periods: %s", query.Query)
			}
			if req.Header.Get("x-ms-continuation") == "" {
				w.Header().Set("x-ms-continuation", "next")
				fmt.Fprint(w, `{"Documents":[{"Timestamp":"2024-02-29 10:00:00","Label_key":"1","Expense":"10.11"}]}`)
			} else {
				fmt.Fprint(w, `{"Documents":[{"Timestamp":"2024-12-31 23:59:59","Label_key":"2","Expense":20},{"Timestamp":"2024-12-01","Expense":2.25}]}`)
			}
		default:
			t.Errorf("unexpected path %s", req.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()
	t.Setenv("Cosmos_DB_Endpoint", server.URL)
	response := get(params, token)
	var report analyticsReport
	if err := json.Unmarshal(response.Body.Bytes(), &report); response.Code != http.StatusOK || err != nil {
		t.Fatalf("analytics returned %d: %s", response.Code, response.Body)
	}
	if direct := report.Spending["Home"].Direct; direct == nil || direct.Current != 2000 || direct.Count != 1 {
		t.Fatalf("Home direct postings = %+v", direct)
	}
	if report.Current.cashFlow != (cashFlow{10050, 3236, 4}) || report.Previous.cashFlow != (cashFlow{7500, 0, 1}) ||
		report.Sources["Salary"].Current != 10050 || report.Spending["Home"].Current != 3011 || report.Spending["Uncategorised"].Current != 225 ||
		report.Sources["Salary"].Previous != 7500 || report.Previous.Series[11].Income != 7500 ||
		report.Spending["Home"].Details["Rent"].Details["Flat"].Current != 1011 ||
		len(report.Current.Series) != 12 || report.Current.Series[1].Expenses != 1011 ||
		report.Current.Series[2].Count != 0 || report.Current.Series[11].Expenses != 2225 {
		t.Errorf("wrong report: %+v", report)
	}
}
