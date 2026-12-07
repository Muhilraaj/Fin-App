package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/gin-gonic/gin"
)

func requestTally(month, token string) *httptest.ResponseRecorder {
	router := gin.New()
	router.GET("/api/monthlyTally", getMonthlyTally)
	request := httptest.NewRequest(http.MethodGet, "/api/monthlyTally?monthYear="+month, nil)
	if token != "" {
		request.AddCookie(&http.Cookie{Name: "token", Value: token})
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func TestMonthlyTallyRequiresSessionAndValidMonth(t *testing.T) {
	if got := requestTally("202601", "").Code; got != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d", got)
	}
	token := transactionTestToken(t)
	for _, month := range []string{"", "202512", "202613", "2026-02", "999912"} {
		if got := requestTally(month, token).Code; got != http.StatusBadRequest {
			t.Errorf("month %q returned %d", month, got)
		}
	}
}

func TestMonthlyTallyIncludesAllPagesThroughSelectedMonth(t *testing.T) {
	token := transactionTestToken(t)
	t.Setenv("Cosmos_DB_Fact_Database", "Fact")
	t.Setenv("Cosmos_DB_Income_Container", "Income")
	t.Setenv("Cosmos_DB_Expense_Container", "Expenses")
	cosmos := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/query+json" {
			t.Errorf("expected a read-only Cosmos query, got %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var query transactionTestQuery
		if err := json.NewDecoder(r.Body).Decode(&query); err != nil {
			t.Errorf("decode query: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		wantParams := []transactionTestParameter{{"@start", "2026-01-01"}, {"@end", "2026-03-01"}}
		if !reflect.DeepEqual(query.Parameters, wantParams) {
			t.Errorf("unexpected cumulative range: %+v", query.Parameters)
		}
		const dateFilter = " FROM c WHERE c.Timestamp >= @start AND c.Timestamp < @end"
		switch {
		case r.URL.Path == "/dbs/Fact/colls/Income/docs" && query.Query == "SELECT c.Income"+dateFilter:
			if r.Header.Get("x-ms-continuation") == "" {
				w.Header().Set("x-ms-continuation", "next")
				fmt.Fprint(w, `{"Documents":[{"Income":"60000.25"}]}`)
			} else {
				fmt.Fprint(w, `{"Documents":[{"Income":50000}]}`)
			}
		case r.URL.Path == "/dbs/Fact/colls/Expenses/docs" && query.Query == "SELECT c.Expense"+dateFilter:
			fmt.Fprint(w, `{"Documents":[{"Expense":45000.25},{"Expense":"58000.50"}]}`)
		default:
			t.Errorf("unexpected query on %s: %s", r.URL.Path, query.Query)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer cosmos.Close()
	t.Setenv("Cosmos_DB_Endpoint", cosmos.URL)

	response := requestTally("202602", token)
	if response.Code != http.StatusOK {
		t.Fatalf("status %d: %s", response.Code, response.Body)
	}
	var got map[string]float64
	if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]float64{"totalIncome": 110000.25, "totalExpense": 103000.75, "balance": 6999.50}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("tally = %v, want %v", got, want)
	}
}
