package main

import (
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

type assetInfo struct {
	Details      map[string]string `json:"details,omitempty"`
	AssetLabelID string            `json:"assetLabelId,omitempty"`
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Unit         string            `json:"unit"`
	Pending      *assetTrade       `json:"pending,omitempty"`
}

type asset struct {
	assetInfo
	PK                   int          `json:"pk"`
	Trades               []assetTrade `json:"trades"`
	PendingCashVersion   string       `json:"pendingCashVersion,omitempty"`
	PendingCashOperation string       `json:"pendingCashOperation,omitempty"`
}

type assetTrade struct {
	ID        string `json:"id"`
	CashID    string `json:"cashId"`
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Quantity  int64  `json:"quantityMicros"`
	Amount    int64  `json:"amountPaise"`
	Fees      int64  `json:"feesPaise"`
	LabelID   string `json:"labelId"`
	Recipient string `json:"onBehalfId,omitempty"`
	Note      string `json:"note,omitempty"`
	CreatedAt string `json:"createdAt"`
	Deleting  bool   `json:"deleting,omitempty"`
}

type tradeInput struct {
	AssetLabelID string            `json:"assetLabelId"`
	Unit         string            `json:"unit"`
	Details      map[string]string `json:"details"`
	ID           string            `json:"id"`
	Type         string            `json:"type"`
	Timestamp    string            `json:"timestamp"`
	Quantity     string            `json:"quantity"`
	Amount       string            `json:"amount"`
	Fees         string            `json:"fees"`
	Recipient    string            `json:"onBehalfId"`
	Note         string            `json:"note"`
	Retry        bool              `json:"retry"`
}

type tradeResult struct {
	assetTrade
	EditExpiresAt string `json:"editExpiresAt,omitempty"`
	Cash          int64  `json:"cashPaise"`
	Profit        int64  `json:"profitPaise"`
}

type holding struct {
	assetInfo
	Version  string        `json:"version,omitempty"`
	Quantity int64         `json:"quantityMicros"`
	Cost     int64         `json:"costPaise"`
	Profit   int64         `json:"profitPaise"`
	Trades   []tradeResult `json:"trades"`
}

const maxSafeUnits int64 = 1<<53 - 1

var decimalInput = regexp.MustCompile("^([0-9]+([.][0-9]*)?|[.][0-9]+)$")

// Parse decimal text directly so a fractional gram or a paise survives a round trip.
func scaledAmount(text string, digits int) (int64, bool) {
	text = strings.TrimSpace(text)
	if !decimalInput.MatchString(text) {
		return 0, false
	}
	whole, fraction, _ := strings.Cut(text, ".")
	if len(fraction) > digits {
		return 0, false
	}
	value, err := strconv.ParseInt(whole+fraction+strings.Repeat("0", digits-len(fraction)), 10, 64)
	return value, err == nil && value <= maxSafeUnits
}

func (input tradeInput) parse(now time.Time) (assetTrade, error) {
	var trade assetTrade
	id, err := uuid.Parse(input.ID)
	if err != nil || id.String() != input.ID {
		return trade, errors.New("invalid transaction ID")
	}
	if input.Type != "buy" && input.Type != "sell" {
		return trade, errors.New("choose purchase or sale")
	}
	timestamp, err := time.ParseInLocation(transactionTimestampLayout, input.Timestamp, transactionLocation)
	if err != nil || timestamp.Format(transactionTimestampLayout) != input.Timestamp || timestamp.After(now) || timestamp.Year() < 1 {
		return trade, errors.New("enter a valid date and time up to now in India")
	}
	quantity, ok := scaledAmount(input.Quantity, 6)
	if !ok || quantity == 0 {
		return trade, errors.New("enter a positive quantity with up to six decimal places")
	}
	amount, ok := scaledAmount(input.Amount, 2)
	if !ok || amount == 0 || amount > 99999999999999 {
		return trade, errors.New("enter a positive amount with up to two decimal places")
	}
	if strings.TrimSpace(input.Fees) == "" {
		input.Fees = "0"
	}
	fees, ok := scaledAmount(input.Fees, 2)
	if !ok || fees > 99999999999999 || (input.Type == "sell" && fees > amount) {
		return trade, errors.New("enter valid fees up to two decimal places. Sale fees cannot exceed proceeds")
	}

	if input.Type == "buy" && !transactionIDPattern.MatchString(input.Recipient) {
		return trade, errors.New("select who the purchase is for")
	}
	if input.Type == "sell" {
		input.Recipient = ""
	}
	if utf8.RuneCountInString(input.Note) > 500 {
		return trade, errors.New("use up to 500 characters for the note")
	}
	return assetTrade{
		ID:   input.ID,
		Type: input.Type, Timestamp: input.Timestamp, Quantity: quantity, Amount: amount, Fees: fees,
		Recipient: input.Recipient, Note: strings.TrimSpace(input.Note),
		CreatedAt: now.UTC().Format(time.RFC3339Nano),
	}, nil
}

func (trade assetTrade) cashID() string {
	// parse has already validated the IST wall time.
	timestamp, _ := time.Parse(transactionTimestampLayout, trade.Timestamp)
	return transactionID(timestamp, trade.LabelID, trade.Recipient)
}

func (trade assetTrade) cashPaise() int64 {
	if trade.Type == "buy" {
		return trade.Amount + trade.Fees
	}
	return trade.Amount - trade.Fees
}

// Allocate the moving average cost to the units sold, rounded to the nearest
// paise. Keeping the remainder in the holding clears all cost on the final sale.
func soldCost(cost, sold, held int64) int64 {
	numerator := new(big.Int).Mul(big.NewInt(cost), big.NewInt(sold))
	numerator.Add(numerator, big.NewInt(held/2))
	return numerator.Quo(numerator, big.NewInt(held)).Int64()
}

func (a *asset) applyTrade(index int, trade assetTrade) {
	switch {
	case trade.Deleting:
		a.Trades = append(a.Trades[:index], a.Trades[index+1:]...)
	case index >= 0:
		a.Trades[index] = trade
	default:
		a.Trades = append(a.Trades, trade)
	}
}

func calculateHolding(a asset) (holding, error) {
	result := holding{assetInfo: a.assetInfo, Trades: make([]tradeResult, 0, len(a.Trades))}
	// Equal timestamps retain entry order. A backdated purchase can change later gains.
	trades := append([]assetTrade(nil), a.Trades...)
	sort.SliceStable(trades, func(i, j int) bool { return trades[i].Timestamp < trades[j].Timestamp })
	for _, trade := range trades {
		row := tradeResult{assetTrade: trade, Cash: trade.cashPaise()}
		switch trade.Type {
		case "buy":
			result.Quantity += trade.Quantity
			result.Cost += row.Cash
		case "sell":
			if trade.Quantity > result.Quantity || trade.Quantity <= 0 {
				return holding{}, fmt.Errorf("sale on %s exceeds the quantity held at that time", trade.Timestamp)
			}
			cost := soldCost(result.Cost, trade.Quantity, result.Quantity)
			result.Quantity -= trade.Quantity
			result.Cost -= cost
			row.Profit = row.Cash - cost
			result.Profit += row.Profit
		default:
			return holding{}, errors.New("unknown asset transaction type")
		}
		if result.Quantity > maxSafeUnits || result.Cost > maxSafeUnits || result.Profit > maxSafeUnits || result.Profit < -maxSafeUnits {
			return holding{}, errors.New("asset totals exceed the supported range")
		}
		result.Trades = append(result.Trades, row)
	}
	return result, nil
}

func (trade assetTrade) cashDocument(a asset) map[string]interface{} {
	field, action := "Income", "Sale"
	if trade.Type == "buy" {
		field, action = "Expense", "Purchase"
	}
	amount := trade.cashPaise()
	note := action + " · " + a.Name
	if trade.Note != "" {
		note += " · " + trade.Note
	}
	item := map[string]interface{}{
		"id": trade.CashID, "pk": 1, "AssetId": a.ID, "AssetTransactionId": trade.ID,
		"Label_key": trade.LabelID, "Timestamp": trade.Timestamp, "CreatedAt": trade.CreatedAt,
		field: fmt.Sprintf("%d.%02d", amount/100, amount%100), field + "_Note": note,
	}
	if trade.Type == "buy" {
		item["User_key"] = trade.Recipient
	}
	return item
}
