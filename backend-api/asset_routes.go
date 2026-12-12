package main

import (
	azcosmosapi "api/azcosmos-api"
	"api/cosmosconfig"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func registerAssetRoutes(router *gin.Engine) {
	api := router.Group("/api", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		if !requireAuth(c) {
			c.Abort()
		}
	})
	api.GET("/settings/asset-labels", getAssetLabels)
	api.POST("/settings/asset-labels", saveAssetLabel)

	group := api.Group("/assets", func(c *gin.Context) {
		container := cosmosconfig.AssetsContainer()
		if strings.TrimSpace(container) == "" || container == cosmosconfig.IncomeContainer() || container == cosmosconfig.ExpenseContainer() {
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "Set Cosmos_DB_Assets_Container to a dedicated asset container for this environment."})
		}
	})
	group.GET("", getAssets)
	group.POST("", recordAssetTrade)
	group.POST("/:id/transactions", recordAssetTrade)
	group.PATCH("/:id/transactions", recordAssetTrade)
	group.DELETE("/:id/transactions", recordAssetTrade)
}

func assetFailure(c *gin.Context, err error) {
	log.Printf("asset operation failed: %v", err)
	switch cosmosStatus(err) {
	case http.StatusConflict, http.StatusPreconditionFailed:
		c.JSON(http.StatusConflict, gin.H{"error": "The asset changed. Refresh the dashboard and check its history before retrying."})
	case http.StatusNotFound:
		c.JSON(http.StatusNotFound, gin.H{"error": "Could not find the asset or its configured Cosmos DB container."})
	default:
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not access assets. Refresh the dashboard to check the transaction status."})
	}
}

func getAssets(c *gin.Context) {
	holdings := []holding{}
	now := time.Now()
	var calculationErr error
	err := azcosmosapi.ForEachItem(c.Request.Context(), cosmosconfig.FactDatabase(), cosmosconfig.AssetsContainer(),
		"SELECT c.id, c.name, c.details, c.assetLabelId, c.unit, c.trades, c.pending, c._etag AS version FROM c", nil, func(row struct {
			asset
			Version string `json:"version"`
		}) {
			if calculationErr != nil {
				return
			}
			var position holding
			position, calculationErr = calculateHolding(row.asset)
			position.Version = row.Version
			for i, trade := range position.Trades {
				if deadline, ok := currentEditDeadline(trade.CreatedAt, now); ok && position.Pending == nil {
					position.Trades[i].EditExpiresAt = deadline.UTC().Format(time.RFC3339Nano)
				}
			}
			holdings = append(holdings, position)
		})
	if err := errors.Join(err, calculationErr); err != nil {
		assetFailure(c, err)
		return
	}
	sort.Slice(holdings, func(i, j int) bool { return strings.ToLower(holdings[i].Name) < strings.ToLower(holdings[j].Name) })
	c.JSON(http.StatusOK, holdings)
}

func normalizedDetails(details map[string]string) map[string]string {
	normalized := map[string]string{}
	for key, value := range details {
		if value = cleanText(value); value != "" {
			normalized[strings.ToLower(key)] = strings.ToLower(value)
		}
	}
	return normalized
}

// Field IDs survive display name changes and preserve existing holding IDs.
func purchaseAssetID(input tradeInput) string {
	identity, _ := json.Marshal([]any{input.AssetLabelID, input.Unit, normalizedDetails(input.Details)})
	return fmt.Sprintf("%x", sha256.Sum256(identity))
}

func newPurchaseAsset(id string, label *assetLabel, input tradeInput) (asset, error) {
	if !label.Active {
		return asset{}, errors.New("Choose an active asset type")
	}
	if input.Unit != label.Unit {
		return asset{}, errors.New("The unit changed in Settings. Refresh before saving")
	}
	info := assetInfo{ID: id, Name: label.Name, Unit: label.Unit, AssetLabelID: label.ID, Details: map[string]string{}}
	for _, field := range label.Fields {
		value := cleanText(input.Details[field])
		if value == "" {
			if label.RequiredFields[field] {
				return asset{}, fmt.Errorf("Enter %s before buying.", label.FieldNames[field])
			}
			continue
		}
		if label.FieldTypes[field] == assetFieldDropdown {
			choice := ""
			for _, option := range label.FieldOptions[field] {
				if strings.EqualFold(option, value) {
					choice = option
					break
				}
			}
			if choice == "" {
				return asset{}, fmt.Errorf("Choose a configured value for %s", label.FieldNames[field])
			}
			value = choice
		} else if utf8.RuneCountInString(value) > 100 {
			return asset{}, fmt.Errorf("Use up to 100 characters for %s", label.FieldNames[field])
		}
		info.Details[field] = value
		info.Name += " · " + value
	}
	for field, value := range input.Details {
		if strings.TrimSpace(value) != "" && info.Details[field] == "" {
			return asset{}, errors.New("Asset fields changed. Refresh before saving")
		}
	}
	return asset{assetInfo: info, PK: 1, Trades: []assetTrade{}}, nil
}

func validCashLabel(c *gin.Context, kind, id string) bool {
	container := cosmosconfig.IncomeLabelContainer()
	if kind == "buy" {
		container = cosmosconfig.LabelContainer()
	}
	label, ok := readTransactionReference(c, container, id, "label")
	if !ok {
		return false
	}
	_, custom := label["Custom"]
	if !cosmosconfig.IsLabelActive(label) || (kind == "buy" && custom) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Choose an active transaction default in Settings → Asset labels."})
		return false
	}
	return true
}

func sameTrade(existing, proposed assetTrade) bool {
	// Retries retain the original posting even when defaults change.
	proposed.LabelID = existing.LabelID
	proposed.CashID = existing.CashID
	proposed.CreatedAt = existing.CreatedAt
	return existing == proposed
}

func assetCashDestination(trade assetTrade) (field, container string) {
	if trade.Type == "buy" {
		return "Expense", cosmosconfig.ExpenseContainer()
	}
	return "Income", cosmosconfig.IncomeContainer()
}

func configureAssetTrade(c *gin.Context, id string, input tradeInput, a *asset, proposed *assetTrade, firstPurchase bool) bool {
	if !firstPurchase && input.Unit != "" && input.Unit != a.Unit {
		c.JSON(http.StatusConflict, gin.H{"error": "The unit differs from this holding. Refresh and try again."})
		return false
	}
	settings, _, ok := loadAssetLabels(c)
	if !ok {
		return false
	}
	labelID := a.AssetLabelID
	if labelID == "" {
		labelID = input.AssetLabelID
	}
	label := settings.find(labelID)
	if label == nil || (input.AssetLabelID != "" && input.AssetLabelID != labelID) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Choose a configured asset type."})
		return false
	}
	if firstPurchase {
		created, err := newPurchaseAsset(id, label, input)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return false
		}
		*a = created
	} else if a.AssetLabelID == "" {
		if label.Unit != a.Unit || !label.Active {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Choose an active asset type with the same unit."})
			return false
		}
		a.AssetLabelID = label.ID
	}
	proposed.LabelID = label.IncomeLabelID
	if proposed.Type == "buy" {
		proposed.LabelID = label.ExpenseLabelID
	}
	if proposed.LabelID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Set the transaction default in Settings → Asset labels before saving."})
		return false
	}
	if !validCashLabel(c, proposed.Type, proposed.LabelID) {
		return false
	}
	if proposed.Type == "buy" {
		_, ok = readTransactionReference(c, cosmosconfig.OnBehalfContainer(), proposed.Recipient, "on-behalf entry")
	}
	return ok
}

// Keep the original posting label and creation time, even if settings changed.
func prepareAssetEdit(c *gin.Context, a *asset, input tradeInput, old assetTrade, next *assetTrade) bool {
	if input.Type != old.Type || (input.Unit != "" && input.Unit != a.Unit) || (input.AssetLabelID != "" && input.AssetLabelID != a.AssetLabelID) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "An edit must keep the original holding and transaction type."})
		return false
	}
	next.LabelID, next.CreatedAt, next.CashID = old.LabelID, old.CreatedAt, old.CashID
	if old.Recipient != next.Recipient {
		if _, ok := readTransactionReference(c, cosmosconfig.OnBehalfContainer(), next.Recipient, "on-behalf entry"); !ok {
			return false
		}
	}
	if old.Timestamp != next.Timestamp || old.Recipient != next.Recipient {
		next.CashID = next.cashID()
	}
	return true
}

// Pin the original cash version so a retry cannot change a newer posting.
func reserveAssetCash(c *gin.Context, a *asset, old assetTrade) bool {
	_, container := assetCashDestination(old)
	item, version, err := azcosmosapi.ReadItem(c.Request.Context(), cosmosconfig.FactDatabase(), container, old.CashID)
	if err != nil {
		writeTransactionStoreError(c, err)
		return false
	}
	if version == "" || !matchesAssetCash(item, old.cashDocument(*a)) {
		c.JSON(http.StatusConflict, gin.H{"error": "The linked cash entry does not match the asset. Check the cash report."})
		return false
	}
	a.PendingCashVersion = string(version)
	return true
}

func recordAssetTrade(c *gin.Context) {
	id := c.Param("id")
	var input tradeInput
	if c.ShouldBindJSON(&input) != nil || input.ID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid asset transaction."})
		return
	}
	deleting := c.Request.Method == http.MethodDelete
	changing := deleting || c.Request.Method == http.MethodPatch
	expected := strings.TrimSpace(c.GetHeader("If-Match"))
	if changing && expected == "" {
		c.JSON(http.StatusPreconditionRequired, gin.H{"error": "Refresh the holding before making changes."})
		return
	}
	byType := id == ""
	if byType {
		if input.Type != "buy" || input.Retry || !transactionIDPattern.MatchString(input.AssetLabelID) || input.Unit == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "Choose an asset type and enter a purchase."})
			return
		}
		id = purchaseAssetID(input)
	} else if !transactionIDPattern.MatchString(id) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid asset ID."})
		return
	}
	var proposed assetTrade
	if !input.Retry && !deleting {
		var err error
		proposed, err = input.parse(time.Now())
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
	}
	ctx := c.Request.Context()
	database, container := cosmosconfig.FactDatabase(), cosmosconfig.AssetsContainer()
	var a asset
	version, err := azcosmosapi.ReadDocument(ctx, database, container, id, &a)
	firstPurchase := byType && cosmosStatus(err) == http.StatusNotFound
	if err != nil && !firstPurchase {
		assetFailure(c, err)
		return
	}
	if !firstPurchase && (version == "" || a.ID != id || a.PK != 1) {
		assetFailure(c, errors.New("invalid asset document or missing version"))
		return
	}
	// A request can omit details when targeting a holding by ID. If supplied,
	// they must describe that holding, including on replays of the same trade.
	if !firstPurchase && input.Details != nil && !reflect.DeepEqual(normalizedDetails(input.Details), normalizedDetails(a.Details)) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Asset details differ from this holding. Refresh and choose the correct holding."})
		return
	}
	index, sourceID := -1, ""
	for i, trade := range a.Trades {
		if trade.ID == input.ID {
			index, sourceID = i, trade.CashID
			break
		}
	}
	var deadline time.Time
	if changing {
		if input.Retry || a.Pending != nil || expected != string(version) {
			writeTransactionConflict(c)
			return
		}
		if index < 0 {
			c.JSON(http.StatusNotFound, gin.H{"error": "Asset transaction not found."})
			return
		}
		var editable bool
		deadline, editable = currentEditDeadline(a.Trades[index].CreatedAt, time.Now())
		if !editable {
			writeTransactionExpired(c)
			return
		}
	} else if index >= 0 && !(input.Retry && a.Pending != nil && a.Pending.ID == input.ID) {
		if !input.Retry && !sameTrade(a.Trades[index], proposed) {
			c.JSON(http.StatusConflict, gin.H{"error": "This transaction ID was already used. Check the asset history."})
			return
		}
		c.Status(http.StatusNoContent)
		return
	}
	// Cosmos cannot commit across containers. Reserve one pending trade using
	// the asset version, then update the cash entry before confirming.
	if a.Pending != nil {
		if a.Pending.ID != input.ID || (!input.Retry && !sameTrade(*a.Pending, proposed)) {
			c.JSON(http.StatusConflict, gin.H{"error": "Finish the pending transaction on the Assets dashboard first."})
			return
		}
	} else {
		if input.Retry {
			c.JSON(http.StatusConflict, gin.H{"error": "Refresh the asset to check its transaction status."})
			return
		}
		if changing {
			old := a.Trades[index]
			if deleting {
				proposed = old
				proposed.Deleting = true
			} else if !prepareAssetEdit(c, &a, input, old, &proposed) {
				return
			}
			if !reserveAssetCash(c, &a, old) {
				return
			}
		} else {
			if !configureAssetTrade(c, id, input, &a, &proposed, firstPurchase) {
				return
			}
			proposed.CashID = proposed.cashID()
		}
		candidate := a
		if changing {
			candidate.Trades = append([]assetTrade(nil), a.Trades...)
		}
		candidate.applyTrade(index, proposed)
		if _, err := calculateHolding(candidate); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		// The query covers historical IDs. The shared cash ID makes Cosmos
		// CreateItem enforce uniqueness even when a manual entry races a retry.
		field, cashContainer := assetCashDestination(proposed)
		key := transactionKey{timestamp: proposed.Timestamp, labelID: proposed.LabelID, onBehalfID: proposed.Recipient}
		if proposed.CashID != sourceID && !transactionDestinationAvailable(c, cashContainer, field, sourceID, key) {
			return
		}
		if changing && !time.Now().Before(deadline) {
			writeTransactionExpired(c)
			return
		}
		a.Pending = &proposed
		a.PendingCashOperation = uuid.NewString()
		if firstPurchase {
			version, err = azcosmosapi.CreateDocument(ctx, database, container, a)
		} else {
			version, err = azcosmosapi.ReplaceDocumentIfMatch(ctx, database, container, id, a, version)
		}
		if err != nil {
			assetFailure(c, err)
			return
		}
	}
	if version == "" {
		assetFailure(c, errors.New("missing reserved asset version"))
		return
	}
	if index < 0 && a.Pending.Deleting {
		writeTransactionConflict(c)
		return
	}
	postErr := applyAssetCash(ctx, a, sourceID)
	switch postErr {
	case nil:
		a.applyTrade(index, *a.Pending)
	case errCashDestinationTaken:
		// Another posting won the race. Release just this reservation.
	default:
		log.Printf("asset cash posting failed: %v", postErr)
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "Transaction pending. Use Finish transaction on the Assets dashboard to retry."})
		return
	}
	a.Pending = nil
	a.PendingCashVersion = ""
	a.PendingCashOperation = ""
	if len(a.Trades) == 0 {
		err = azcosmosapi.DeleteItemIfMatch(ctx, database, container, id, version)
	} else {
		_, err = azcosmosapi.ReplaceDocumentIfMatch(ctx, database, container, id, a, version)
	}
	if err != nil {
		assetFailure(c, err)
		return
	}
	if postErr == errCashDestinationTaken {
		c.JSON(http.StatusConflict, gin.H{
			"code":  "asset_cash_conflict",
			"error": "This transaction was canceled. Check the cash report and use a different date or time if you need to record it again.",
		})
		return
	}
	c.Status(http.StatusNoContent)
}

var errCashDestinationTaken = errors.New("cash operation could not be applied")

type assetCashReceipt struct {
	ID          string `json:"id"`
	PK          int    `json:"pk"`
	TTL         int    `json:"ttl"`
	Reservation string `json:"reservation"`
	Applied     bool   `json:"applied"`
}

func assetCashReceiptID(assetID, key string) string {
	return fmt.Sprintf("asset-op-%x", sha256.Sum256([]byte(assetID+":"+key)))
}

func applyAssetCash(ctx context.Context, a asset, sourceID string) error {
	trade := a.Pending
	database := cosmosconfig.FactDatabase()
	_, container := assetCashDestination(*trade)
	version := azcore.ETag(a.PendingCashVersion)
	if sourceID != "" && version == "" {
		return errors.New("missing cash version for pending change")
	}

	reservation := a.PendingCashOperation
	legacy := reservation == ""
	if legacy {
		reservation = "legacy-" + trade.CreatedAt + "-" + a.PendingCashVersion
	}
	key := reservation
	if sourceID == "" {
		// A purchase or sale can be replayed even after its holding is deleted.
		key = trade.ID
	}
	receipt := assetCashReceipt{ID: assetCashReceiptID(a.ID, key), PK: 1, TTL: -1, Reservation: reservation, Applied: true}

	var item map[string]interface{}
	if trade.Deleting {
		// A completed trade from before receipts were introduced needs a
		// creation guard before its cash ID can be made available again.
		guard := assetCashReceipt{ID: assetCashReceiptID(a.ID, trade.ID), PK: 1, TTL: -1}
		if _, err := azcosmosapi.CreateDocument(ctx, database, container, guard); err != nil && cosmosStatus(err) != http.StatusConflict {
			return err
		}
	} else {
		item = trade.cashDocument(a)
	}
	// Older pending creations may have used a different cash ID.
	if legacy && sourceID == "" && strings.HasPrefix(trade.CashID, "asset-") {
		existing, _, err := azcosmosapi.ReadItem(ctx, database, container, trade.CashID)
		if err == nil && matchesAssetCash(existing, item) {
			return commitAssetCashReceipt(ctx, database, container, receipt)
		}
		if cosmosStatus(err) != http.StatusNotFound {
			return errors.Join(errors.New("could not verify the legacy cash posting"), err)
		}
		trade.CashID = trade.cashID()
		item = trade.cashDocument(a)
	}
	err := azcosmosapi.ApplyItemBatch(ctx, database, container, sourceID, item, version, receipt)
	if err == nil {
		return nil
	}
	status := cosmosStatus(err)
	if status != http.StatusConflict && status != http.StatusPreconditionFailed && status != http.StatusNotFound {
		return err
	}
	var result assetCashReceipt
	_, readErr := azcosmosapi.ReadDocument(ctx, database, container, receipt.ID, &result)
	if readErr == nil {
		return result.resultFor(reservation)
	}
	if cosmosStatus(readErr) != http.StatusNotFound {
		return readErr
	}
	if legacy {
		// An interrupted write from before receipts may already have posted.
		current, _, lookupErr := azcosmosapi.ReadItem(ctx, database, container, trade.CashID)
		if lookupErr != nil && cosmosStatus(lookupErr) != http.StatusNotFound {
			return lookupErr
		}
		linked := current["AssetId"] == a.ID && current["AssetTransactionId"] == trade.ID
		if (trade.Deleting && !linked) || (!trade.Deleting && matchesAssetCash(current, item)) {
			return commitAssetCashReceipt(ctx, database, container, receipt)
		}
		if linked {
			return err
		}
	}
	if status != http.StatusConflict {
		return err
	}

	// Fence off the canceled operation before releasing the holding. A
	// successful concurrent cash batch wins and must be confirmed instead.
	receipt.Applied = false
	return commitAssetCashReceipt(ctx, database, container, receipt)
}

func commitAssetCashReceipt(ctx context.Context, database, container string, receipt assetCashReceipt) error {
	reservation := receipt.Reservation
	_, err := azcosmosapi.CreateDocument(ctx, database, container, receipt)
	if cosmosStatus(err) == http.StatusConflict {
		id := receipt.ID
		receipt = assetCashReceipt{}
		_, err = azcosmosapi.ReadDocument(ctx, database, container, id, &receipt)
	}
	if err != nil {
		return err
	}
	return receipt.resultFor(reservation)
}

func (receipt assetCashReceipt) resultFor(reservation string) error {
	if receipt.Reservation != reservation || !receipt.Applied {
		return errCashDestinationTaken
	}
	return nil
}

func matchesAssetCash(existing, expected map[string]interface{}) bool {
	for key, want := range expected {
		if fmt.Sprint(existing[key]) != fmt.Sprint(want) {
			return false
		}
	}
	return true
}
