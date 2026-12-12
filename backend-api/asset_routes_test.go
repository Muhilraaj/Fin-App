package main

import (
	"api/cosmosconfig"
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

// Exercise the real Cosmos client, including If-Match and a failed confirmation
// after the cash document has already been saved.
func TestAssetCashPostingAndRecovery(t *testing.T) {
	token := transactionTestToken(t)
	for key, value := range map[string]string{
		"Fact_Database": "Fact", "Dim_Database": "Dim", "Assets_Container": "Assets",
		"Expense_Container": "Expense", "Income_Container": "Income", "Label_Container": "Labels",
		"Income_Label_Container": "Sources", "OnBehalf_Container": "People",
		"Asset_Label_Container": "AssetLabels",
	} {
		t.Setenv("Cosmos_DB_"+key, value)
	}
	type doc = map[string]interface{}
	docs := map[string]doc{
		"/dbs/Dim/colls/Labels/docs/gold":  {"id": "gold"},
		"/dbs/Dim/colls/Sources/docs/sale": {"id": "sale"},
		"/dbs/Dim/colls/People/docs/me":    {"id": "me"},
	}
	var mu sync.Mutex
	version := 0
	etag := func() string { return fmt.Sprintf("%q", fmt.Sprint(version)) }
	cashVersion := 0
	cashTag := func() string { return fmt.Sprintf(`"cash-%d"`, cashVersion) }
	failConfirmation := true
	failIncome := true
	failCashLookup := false
	staleDuplicateCheck := false
	pause := make(chan struct{}, 1)
	arrived, resume := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		encode := json.NewEncoder(w).Encode
		fail := func(status int) {
			w.WriteHeader(status)
			_ = encode(doc{"code": http.StatusText(status), "message": "test failure"})
		}
		path := r.URL.Path
		isCash := strings.Contains(path, "/colls/Income/") || strings.Contains(path, "/colls/Expense/")
		if r.Method == "GET" {
			if failCashLookup && isCash && !strings.Contains(path, "/docs/asset-op-") {
				fail(400)
				return
			}
			item, ok := docs[path]
			if !ok {
				fail(404)
				return
			}
			w.Header().Set("ETag", etag())
			if isCash {
				w.Header().Set("ETag", cashTag())
			}
			_ = encode(item)
			return
		}
		if r.Method == "DELETE" {
			if r.Header.Get("If-Match") != etag() || !strings.Contains(path, "/colls/Assets/") || docs[path]["pending"] == nil {
				t.Errorf("unexpected reservation cleanup: %s", path)
				fail(412)
				return
			}
			delete(docs, path)
			w.WriteHeader(204)
			return
		}
		var raw json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
			t.Error(err)
			fail(400)
			return
		}
		if raw[0] == '[' {
			if path == "/dbs/Fact/colls/Expense/docs" {
				select {
				case <-pause:
					mu.Unlock()
					close(arrived)
					<-resume
					mu.Lock()
				default:
				}
			}
			if path == "/dbs/Fact/colls/Income/docs" && failIncome {
				failIncome = false
				fail(400)
				return
			}
			var ops []struct {
				ID, IfMatch, OperationType string
				ResourceBody               doc
			}
			if json.Unmarshal(raw, &ops) != nil || len(ops) < 2 || ops[0].ResourceBody["applied"] != true {
				t.Error("expected a cash batch with a receipt")
				fail(400)
				return
			}
			changes := map[string]doc{}
			results := make([]doc, len(ops))
			for i, op := range ops {
				key := path + "/" + op.ID
				switch op.OperationType {
				case "Create":
					key = path + "/" + fmt.Sprint(op.ResourceBody["id"])
					if docs[key] != nil {
						fail(409)
						return
					}
					changes[key] = op.ResourceBody
					results[i] = doc{"statusCode": 201}
				case "Delete", "Replace":
					if docs[key] == nil {
						fail(404)
						return
					}
					if op.IfMatch != cashTag() {
						fail(412)
						return
					}
					changes[key] = op.ResourceBody
					results[i] = doc{"statusCode": 204}
				default:
					t.Errorf("unexpected batch operation: %s", op.OperationType)
					fail(400)
					return
				}
			}
			// Commit only if every operation succeeded.
			for key, item := range changes {
				if item == nil {
					delete(docs, key)
				} else {
					docs[key] = item
				}
			}
			cashVersion++
			_ = encode(results)
			return
		}
		var item doc
		if err := json.Unmarshal(raw, &item); err != nil {
			t.Error(err)
			fail(400)
			return
		}
		if query, ok := item["query"].(string); ok {
			rows := []doc{}
			if staleDuplicateCheck && strings.Contains(query, "SELECT TOP 1") {
				_ = encode(doc{"Documents": rows, "_count": 0})
				return
			}
			for key, row := range docs {
				if strings.HasPrefix(key, path+"/") {
					if row["applied"] != nil && (strings.Contains(query, "IS_DEFINED(c.Label_key)") || strings.Contains(query, "WHERE c.Timestamp")) {
						continue
					}
					if strings.Contains(query, "c._etag AS version") {
						row["version"] = etag()
					}
					rows = append(rows, row)
				}
			}
			_ = encode(doc{"Documents": rows, "_count": len(rows)})
			return
		}
		if item["pk"] != float64(1) {
			t.Errorf("wrong partition: %v", item)
		}
		switch r.Method {
		case "POST":
			key := path + "/" + fmt.Sprint(item["id"])
			if docs[key] != nil {
				fail(409)
				return
			}
			docs[key] = item
			w.Header().Set("ETag", etag())
			w.WriteHeader(201)
		case "PUT":
			if r.Header.Get("If-Match") != etag() || docs[path] == nil {
				fail(412)
				return
			}
			if strings.Contains(path, "/colls/Assets/") && item["pending"] == nil && failConfirmation {
				failConfirmation = false
				fail(412)
				return
			}
			docs[path] = item
			version++
			w.Header().Set("ETag", etag())
		default:
			t.Errorf("unexpected %s %s", r.Method, path)
			fail(400)
		}
	}))
	defer server.Close()
	t.Setenv("Cosmos_DB_Endpoint", server.URL)
	router := gin.New()
	registerAssetRoutes(router)
	router.GET("/api/expense", getExpense)
	router.GET("/api/income", getIncome)
	router.POST("/api/income", postIncome)
	router.GET("/api/monthlyTally", getMonthlyTally)
	router.DELETE("/api/expense/:id", mutateTransaction("Expense", cosmosconfig.ExpenseContainer))
	ifMatch := `"version"`
	call := func(method, path string, body interface{}, status int, out interface{}) {
		t.Helper()
		data, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(data))
		r.AddCookie(&http.Cookie{Name: "token", Value: token})
		r.Header.Set("If-Match", ifMatch)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s got %d, want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		if out != nil {
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}
	const base = "/api/assets"
	unauth := httptest.NewRecorder()
	router.ServeHTTP(unauth, httptest.NewRequest("GET", base, nil))
	if unauth.Code != 401 {
		t.Fatal("expected authentication")
	}
	for _, invalid := range []string{"", "Expense", "Income"} {
		t.Setenv("Cosmos_DB_Assets_Container", invalid)
		call("GET", base, nil, 503, nil)
	}
	t.Setenv("Cosmos_DB_Assets_Container", "Assets")
	const labelsPath = "/api/settings/asset-labels"
	var settings struct {
		Labels  []assetLabel
		Version string
	}
	call("GET", labelsPath, nil, 200, &settings)
	if len(settings.Labels) != 4 || settings.Labels[0].Name != "Gold" || settings.Labels[1].Name != "Equity" || settings.Labels[2].Name != "Bond" || settings.Labels[3].Name != "Land" {
		t.Fatalf("unexpected initial labels: %+v", settings)
	}
	gold := settings.Labels[0]
	gold.Fields = append(gold.Fields, "Vault")
	gold.FieldNames["Vault"] = "Vault"
	gold.RequiredFields["Vault"] = true
	gold.FieldTypes = map[string]string{"Purity": "dropdown", "Form": "dropdown", "Vault": "value"}
	gold.FieldExamples = map[string]string{"Vault": "Home safe"}
	gold.ExpenseLabelID = "gold"
	gold.IncomeLabelID = "sale"
	edit := doc{"version": settings.Version, "label": gold}
	call("POST", labelsPath, edit, 200, nil)
	call("POST", labelsPath, edit, 409, nil)
	settings.Labels = nil
	call("GET", labelsPath, nil, 200, &settings)
	if !reflect.DeepEqual(settings.Labels[0], gold) {
		t.Fatal("saved label defaults were lost")
	}
	emptyDropdown := assetLabel{Name: "Silver", Unit: "g", Fields: []string{"Form"}, FieldTypes: map[string]string{"Form": "dropdown"}}
	call("POST", labelsPath, doc{"version": settings.Version, "label": emptyDropdown}, 400, nil)
	call("POST", labelsPath, doc{"version": settings.Version, "label": assetLabel{Name: " GOLD ", Unit: "oz"}}, 409, nil)
	call("POST", labelsPath, doc{"version": settings.Version, "label": assetLabel{Name: "Silver", Unit: "g", ExpenseLabelID: "unknown"}}, 400, nil)
	var silver assetLabel
	call("POST", labelsPath, doc{"version": settings.Version, "label": assetLabel{Name: "Silver", Unit: "g", Active: false}}, 200, &silver)
	if silver.ID == "" {
		t.Fatal("missing ID for new label")
	}
	buy := tradeInput{ID: "434bb7a6-9cc1-4297-8fb8-f37db540d7cf", Type: "buy", Timestamp: "2026-01-01 10:00:00", Quantity: "2", Amount: "100", Fees: "2", Recipient: "me", AssetLabelID: "gold", Unit: "g", Details: map[string]string{"Purity": "22K", "Form": "Coin", "Vault": " Home  safe "}}
	sell := tradeInput{ID: "4d34c250-98f1-425d-b6cf-cfb594fd6823", Type: "sell", Timestamp: "2026-01-02 10:00:00", Quantity: "1", Amount: "70", Fees: "1"}
	invalid := buy
	invalid.AssetLabelID = silver.ID
	call("POST", base, invalid, 400, nil)
	invalid.AssetLabelID = "equity"
	invalid.Unit = "shares"
	invalid.Details = nil
	call("POST", base, invalid, 400, nil)
	invalid = buy
	invalid.Details = map[string]string{"Purity": "Unconfigured", "Form": "Coin", "Vault": "Bank"}
	call("POST", base, invalid, 400, nil)
	invalid.Details = map[string]string{"Purity": "22K", "Form": "Coin", "Vault": "  "}
	call("POST", base, invalid, 400, nil)
	invalid.Details = map[string]string{"Purity": "22K", "Vault": "Bank"}
	call("POST", base, invalid, 400, nil)
	invalid = buy
	invalid.Quantity = "0"
	call("POST", base, invalid, 400, nil)
	var empty []holding
	call("GET", base, nil, 200, &empty)
	if len(empty) != 0 {
		t.Fatal("invalid purchase left an empty holding")
	}
	assetID := purchaseAssetID(buy)
	path := base + "/" + assetID + "/transactions"
	// A client-supplied cash label must never override the configured default.
	call("POST", base, struct {
		tradeInput
		Override string `json:"labelId"`
	}{buy, "wrong"}, 409, nil)
	refresh := func(count int, pending bool) holding {
		t.Helper()
		var rows []holding
		call("GET", base, nil, 200, &rows)
		if len(rows) != 1 || len(rows[0].Trades) != count || (rows[0].Pending != nil) != pending {
			t.Fatalf("expected one holding with %d trades and pending=%t, got %+v", count, pending, rows)
		}
		return rows[0]
	}
	current := refresh(0, true)
	if current.Quantity != 0 {
		t.Fatalf("pending: %+v", current)
	}
	if current.Unit != "g" || current.AssetLabelID != "gold" {
		t.Fatal("changing the label changed an existing holding")
	}
	if current.Name != "Gold · 22K · Coin · Home safe" || current.Details["Vault"] != "Home safe" {
		t.Fatal("missing configured details")
	}
	cashID := current.Pending.CashID
	if cashID != current.Pending.cashID() {
		t.Fatal("purchase and manual expense keys differ")
	}
	// Pause the cash batch of a retry until the purchase has been deleted.
	pause <- struct{}{}
	delayed := make(chan int, 1)
	go func(id string) {
		body, _ := json.Marshal(tradeInput{ID: id, Retry: true})
		req := httptest.NewRequest("POST", path, bytes.NewReader(body))
		req.AddCookie(&http.Cookie{Name: "token", Value: token})
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		delayed <- response.Code
	}(buy.ID)
	released := false
	defer func() {
		if !released {
			close(resume)
		}
	}()
	select {
	case <-arrived:
	case <-time.After(5 * time.Second):
		t.Fatal("retry did not reach its cash batch")
	}
	// Renaming changes only the displayed name. A retry still finds the
	// original pending purchase, even after switching its unit and defaults.
	call("GET", labelsPath, nil, 200, &settings)
	gold.FieldNames["Purity"] = "Karat"
	gold.Unit = "oz"
	gold.Active = false
	gold.ExpenseLabelID = ""
	call("POST", labelsPath, doc{"version": settings.Version, "label": gold}, 200, nil)
	call("POST", path, sell, 409, nil)
	call("POST", base, buy, 204, nil)
	call("POST", path, tradeInput{ID: buy.ID, Retry: true}, 204, nil)
	call("POST", path, buy, 204, nil)
	wrong := buy
	wrong.Details = map[string]string{"Purity": "24K", "Form": "Bar"}
	call("POST", path, wrong, 400, nil)
	wrong = sell
	wrong.Details = map[string]string{"Purity": "24K", "Form": "Bar"}
	call("POST", path, wrong, 400, nil)
	duplicate := buy
	duplicate.ID = "23dddc87-83cb-4c36-96ba-1ab1a46527ce"
	call("POST", path, duplicate, 400, nil)
	call("GET", labelsPath, nil, 200, &settings)
	if settings.Labels[0].FieldNames["Purity"] != "Karat" {
		t.Fatal("renaming the detail lost its permanent key")
	}
	gold.ExpenseLabelID = "gold"
	call("POST", labelsPath, doc{"version": settings.Version, "label": gold}, 200, nil)
	call("POST", path, duplicate, 409, nil)
	buy.Amount = "200"
	call("POST", path, buy, 409, nil)
	call("DELETE", "/api/expense/"+cashID, nil, 409, nil)
	call("POST", path, sell, 503, nil)
	// A manual posting while the sale is pending must neither double the
	// tally nor get silently adopted as an asset transaction.
	call("POST", "/api/income", doc{"Income": "69.00", "Label_key": "sale", "Timestamp": "01/02/2026 10:00:00"}, 200, nil)
	retry := tradeInput{ID: sell.ID, Retry: true}
	// An older pending sale must survive an inconclusive lookup of its cash entry.
	mu.Lock()
	delete(docs["/dbs/Fact/colls/Assets/docs/"+assetID], "pendingCashOperation")
	failCashLookup = true
	mu.Unlock()
	call("POST", path, retry, 503, nil)
	mu.Lock()
	failCashLookup = false
	mu.Unlock()
	call("POST", path, retry, 409, nil)
	var tally map[string]float64
	call("GET", "/api/monthlyTally?monthYear=202601", nil, 200, &tally)
	if tally["totalIncome"] != 69 || tally["balance"] != -33 {
		t.Fatalf("retry duplicated manual posting: %v", tally)
	}
	current = refresh(1, false)
	if current.Quantity != 2000000 {
		t.Fatalf("duplicate sale was not safely canceled: %+v", current)
	}
	// A canceled request cannot create cash after its destination frees up.
	mu.Lock()
	delete(docs, "/dbs/Fact/colls/Income/docs/"+(assetTrade{Timestamp: sell.Timestamp, LabelID: "sale"}).cashID())
	staleDuplicateCheck = true
	mu.Unlock()
	call("POST", path, sell, 409, nil)
	sell.ID = "1bcfb603-b2ea-4030-b314-36ab3a0d0938"
	retry.ID = sell.ID
	call("POST", path, sell, 204, nil)
	call("POST", path, tradeInput{ID: sell.ID, Retry: true}, 204, nil)
	// Simulate parallel purchases that both passed the duplicate query.
	// The unique cash ID must also protect different assets in that race.
	call("GET", labelsPath, nil, 200, &settings)
	gold.Active = true
	gold.Unit = "g"
	call("POST", labelsPath, doc{"version": settings.Version, "label": gold}, 200, nil)
	call("POST", path, duplicate, 409, nil)
	duplicate.Details = map[string]string{"Purity": "24K", "Form": "Bar", "Vault": "Bank"}
	call("POST", base, duplicate, 409, nil)
	current = refresh(2, false)
	if current.Quantity != 1000000 || current.Cost != 5100 || current.Profit != 1800 {
		t.Fatalf("holding: %+v", current)
	}
	call("GET", "/api/monthlyTally?monthYear=202601", nil, 200, &tally)
	if tally["totalExpense"] != 102 || tally["totalIncome"] != 69 || tally["balance"] != -33 {
		t.Fatalf("tally: %v", tally)
	}
	for _, report := range []string{"expense", "income", "expense?monthYear=202601", "income?monthYear=202601"} {
		var result struct{ Data []doc }
		call("GET", "/api/"+report, nil, 202, &result)
		if len(result.Data) != 1 || result.Data[0]["AssetId"] != assetID || result.Data[0]["editExpiresAt"] != nil {
			t.Fatalf("unexpected linked %s report: %v", report, result)
		}
	}
	mu.Lock()
	expense := docs["/dbs/Fact/colls/Expense/docs/"+cashID]
	income := docs["/dbs/Fact/colls/Income/docs/"+current.Trades[1].CashID]
	mu.Unlock()
	if expense["AssetId"] != assetID || expense["User_key"] != "me" || expense["Label_key"] != "gold" || income["AssetId"] != assetID || income["Label_key"] != "sale" || income["Timestamp"] != sell.Timestamp {
		t.Fatalf("incorrect links: %v %v", expense, income)
	}

	call("GET", labelsPath, nil, 200, &settings)
	gold.Fields = append(gold.Fields, "Dealer")
	gold.RequiredFields["Dealer"] = true
	call("POST", labelsPath, doc{"version": settings.Version, "label": gold}, 200, nil)
	extra := buy
	extra.ID, extra.Timestamp = "496b84aa-14a5-4c51-93c6-939c7d5d613b", "2026-01-04 10:00:00"
	call("POST", path, extra, 204, nil)
	newHolding := extra
	newHolding.Details = map[string]string{"Purity": "24K", "Form": "Bar", "Vault": "Bank"}
	call("POST", base, newHolding, 400, nil)
	ifMatch = refresh(3, false).Version
	// Simulate a confirmed purchase from before receipts were introduced.
	mu.Lock()
	delete(docs, "/dbs/Fact/colls/Expense/docs/"+assetCashReceiptID(assetID, extra.ID))
	mu.Unlock()
	call("DELETE", path, doc{"id": extra.ID}, 204, nil)
	call("POST", path, extra, 409, nil)
	call("GET", labelsPath, nil, 200, &settings)
	gold.Fields = gold.Fields[:len(gold.Fields)-1]
	delete(gold.RequiredFields, "Dealer")
	call("POST", labelsPath, doc{"version": settings.Version, "label": gold}, 200, nil)

	// The trade date is backdated. The original save time governs edits.
	before := refresh(2, false)
	if before.Version == "" || before.Trades[0].EditExpiresAt == "" {
		t.Fatal("missing version or edit window")
	}
	ifMatch = ""
	call("PATCH", path, buy, 428, nil)
	call("DELETE", path, doc{"id": buy.ID}, 428, nil)
	ifMatch = "stale"
	call("PATCH", path, buy, 409, nil)
	call("DELETE", path, doc{"id": sell.ID}, 409, nil)
	ifMatch = before.Version
	bad := buy
	bad.Quantity = "0.5"
	call("PATCH", path, bad, 400, nil) // Would oversell on the following day.
	bad = buy
	bad.Type = "sell"
	call("PATCH", path, bad, 400, nil)
	buy.Note = "Corrected purchase"
	mu.Lock()
	failConfirmation = true
	mu.Unlock()
	call("PATCH", path, buy, 409, nil)
	call("POST", path, tradeInput{ID: buy.ID, Retry: true}, 204, nil)
	call("PATCH", path, buy, 409, nil) // Original version is stale.
	edited := refresh(2, false)
	if edited.Cost != 10100 || edited.Profit != -3200 || edited.Trades[0].Note != buy.Note || edited.Trades[0].EditExpiresAt != before.Trades[0].EditExpiresAt {
		t.Fatalf("incorrect purchase edit: %+v", edited)
	}
	ifMatch = edited.Version
	sell.Amount, sell.Fees, sell.Timestamp = "80", "2", "2026-01-03 10:00:00"
	// Even if a duplicate wins after the availability query, the batch must
	// leave the previous cash entry and the original sale intact.
	destination := "/dbs/Fact/colls/Income/docs/" + (assetTrade{Timestamp: sell.Timestamp, LabelID: "sale"}).cashID()
	mu.Lock()
	docs[destination] = doc{"id": "manual"}
	mu.Unlock()
	call("PATCH", path, sell, 409, nil)
	edited = refresh(2, false)
	if edited.Trades[1].CashID != before.Trades[1].CashID {
		t.Fatal("duplicate destination changed sale")
	}
	mu.Lock()
	delete(docs, destination)
	failConfirmation = true
	mu.Unlock()
	ifMatch = edited.Version
	call("PATCH", path, sell, 409, nil)
	call("POST", path, retry, 204, nil)
	edited = refresh(2, false)
	if edited.Profit != -2300 || edited.Trades[1].CashID == before.Trades[1].CashID || edited.Trades[1].CreatedAt != before.Trades[1].CreatedAt {
		t.Fatalf("incorrect sale edit: %+v", edited)
	}
	call("GET", "/api/monthlyTally?monthYear=202601", nil, 200, &tally)
	if tally["totalExpense"] != 202 || tally["totalIncome"] != 78 || tally["balance"] != -124 {
		t.Fatalf("edited tally: %v", tally)
	}
	ifMatch = edited.Version
	call("DELETE", path, doc{"id": buy.ID}, 400, nil) // Would invalidate the sale.
	mu.Lock()
	trades := docs["/dbs/Fact/colls/Assets/docs/"+assetID]["trades"].([]interface{})
	trades[0].(doc)["createdAt"] = time.Now().Add(-transactionEditWindow).Format(time.RFC3339Nano)
	mu.Unlock()
	call("PATCH", path, buy, 403, nil)
	call("DELETE", path, doc{"id": buy.ID}, 403, nil)
	if refresh(2, false).Trades[0].EditExpiresAt != "" {
		t.Fatal("expired purchase still editable")
	}

	mu.Lock()
	trades[0].(doc)["createdAt"] = edited.Trades[0].CreatedAt
	docs[destination]["AssetTransactionId"] = "unrelated"
	mu.Unlock()
	call("DELETE", path, doc{"id": sell.ID}, 409, nil)
	mu.Lock()
	docs[destination]["AssetTransactionId"] = sell.ID
	failConfirmation = true
	mu.Unlock()
	call("DELETE", path, doc{"id": sell.ID}, 409, nil)
	current = refresh(2, true)
	if !current.Pending.Deleting || current.Trades[0].EditExpiresAt != "" {
		t.Fatalf("expected pending deletion: %+v", current)
	}
	// Retry once with missing cash, then after a manual entry reused its ID.
	mu.Lock()
	failConfirmation = true
	mu.Unlock()
	call("POST", path, retry, 409, nil)
	mu.Lock()
	docs[destination] = doc{"id": edited.Trades[1].CashID, "Income": "15.00"}
	mu.Unlock()
	call("POST", path, retry, 204, nil)
	mu.Lock()
	if docs[destination]["Income"] != "15.00" {
		t.Error("retry changed an unrelated cash entry")
	}
	delete(docs, destination)
	mu.Unlock()
	current = refresh(1, false)
	if current.Quantity != 2000000 || current.Cost != 20200 || current.Profit != 0 {
		t.Fatalf("holding after deleting sale: %+v", current)
	}
	call("GET", "/api/monthlyTally?monthYear=202601", nil, 200, &tally)
	if tally["totalExpense"] != 202 || tally["totalIncome"] != 0 || tally["balance"] != -202 {
		t.Fatalf("tally after deleting sale: %v", tally)
	}
	ifMatch = current.Version
	call("DELETE", path, doc{"id": buy.ID}, 204, nil)
	close(resume)
	released = true
	select {
	case status := <-delayed:
		if status != 409 {
			t.Fatalf("stale confirmation got %d, want 409", status)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("delayed retry did not finish")
	}
	// A full replay cannot create a new holding from the same ID either.
	call("POST", base, buy, 409, nil)
	var list []holding
	call("GET", base, nil, 200, &list)
	call("GET", "/api/monthlyTally?monthYear=202601", nil, 200, &tally)
	if len(list) != 0 || tally["totalExpense"] != 0 || tally["balance"] != 0 {
		t.Fatalf("last purchase left holding or cash: %+v %v", list, tally)
	}
}
