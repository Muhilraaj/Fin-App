package main

import (
	"reflect"
	"testing"
	"time"
)

func TestAssetDetailSettings(t *testing.T) {
	settings := assetPresets()
	for id, want := range map[string]map[string]bool{
		"gold": {"Purity": true, "Form": true}, "equity": {"Ticker": true, "Exchange": true},
		"bond": {"Issuer": true}, "land": {"Plot number": true},
	} {
		if !reflect.DeepEqual(settings.find(id).RequiredFields, want) {
			t.Fatalf("incorrect required fields for %s", id)
		}
	}
	// Old settings keep their original keys and explicit optional fields.
	gold := settings.find("gold")
	gold.RequiredFields = map[string]bool{}
	gold.FieldTypes = map[string]string{"Purity": "lov"}
	gold.FieldNames = nil
	if err := gold.normalizeFields(nil); err != nil {
		t.Fatal(err)
	}
	if len(gold.RequiredFields) != 0 || gold.FieldNames["Purity"] != "Purity" || gold.FieldTypes["Purity"] != "dropdown" || gold.FieldTypes["Form"] != "dropdown" {
		t.Fatalf("incorrect normalization: %+v", gold)
	}
	buy := tradeInput{AssetLabelID: gold.ID, Unit: gold.Unit, Details: map[string]string{"Purity": "22K", "Form": "Coin"}}
	before := purchaseAssetID(buy)
	gold.FieldNames["Purity"] = "Karat"
	after, err := newPurchaseAsset(purchaseAssetID(buy), gold, buy)
	if err != nil || after.ID != before || after.Name != "Gold · 22K · Coin" {
		t.Fatalf("rename split the holding: %+v %v", after, err)
	}
}

func TestAssetAverageCostAndLiquidation(t *testing.T) {
	// Insert the first purchase last to exercise historical replay.
	a := asset{Trades: []assetTrade{
		{Type: "buy", Timestamp: "2026-02-01", Quantity: 1000000, Amount: 20000},
		{Type: "sell", Timestamp: "2026-03-01", Quantity: 500000, Amount: 8000, Fees: 100},
		{Type: "buy", Timestamp: "2026-01-01", Quantity: 1000000, Amount: 10000, Fees: 3},
	}}
	h, err := calculateHolding(a)
	if err != nil || h.Quantity != 1500000 || h.Cost != 22502 || h.Profit != 399 || h.Trades[2].Cash != 7900 {
		t.Fatalf("partial sale: %+v %v", h, err)
	}
	a.Trades = append(a.Trades, assetTrade{Type: "sell", Timestamp: "2026-04-01", Quantity: 1500000, Amount: 21000})
	h, err = calculateHolding(a)
	if err != nil || h.Quantity != 0 || h.Cost != 0 || h.Profit != -1103 || h.Trades[3].Profit != -1502 {
		t.Fatalf("liquidation: %+v %v", h, err)
	}
	// A later purchase cannot fund an earlier sale.
	a.Trades = append(a.Trades, assetTrade{Type: "buy", Timestamp: "2026-05-01", Quantity: 1000000, Amount: 10000},
		assetTrade{Type: "sell", Timestamp: "2026-03-20", Quantity: 1, Amount: 1})
	if _, err := calculateHolding(a); err == nil {
		t.Fatal("accepted backdated oversale")
	}
}

func TestTradeValidation(t *testing.T) {
	now := time.Date(2026, 2, 1, 0, 0, 0, 0, transactionLocation)
	input := tradeInput{ID: "d1e0516a-7178-4025-9dd1-edfbe741810b", Type: "buy", Timestamp: "2026-01-31 23:59:59", Quantity: ".000001", Amount: "10.01", Recipient: "user"}
	trade, err := input.parse(now)
	if err != nil || trade.Quantity != 1 || trade.Amount != 1001 || trade.Fees != 0 {
		t.Fatalf("%+v %v", trade, err)
	}
	for name, change := range map[string]func(*tradeInput){
		"future":            func(i *tradeInput) { i.Timestamp = "2026-02-01 00:00:01" },
		"zero quantity":     func(i *tradeInput) { i.Quantity = "0" },
		"too precise":       func(i *tradeInput) { i.Quantity = "0.0000001" },
		"fraction of paise": func(i *tradeInput) { i.Amount = "1.001" },
		"negative fees":     func(i *tradeInput) { i.Fees = "-1" },
		"excess fees":       func(i *tradeInput) { i.Type = "sell"; i.Fees = "12" },
		"missing recipient": func(i *tradeInput) { i.Recipient = "" },
	} {
		invalid := input
		change(&invalid)
		if _, err := invalid.parse(now); err == nil {
			t.Errorf("accepted %s", name)
		}
	}
}
