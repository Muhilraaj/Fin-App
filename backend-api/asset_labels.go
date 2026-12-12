package main

import (
	azcosmosapi "api/azcosmos-api"
	"api/cosmosconfig"
	"fmt"
	"log"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const assetLabelsID = "asset-labels"

const (
	assetFieldDropdown = "dropdown"
	assetFieldValue    = "value"
)

type assetLabel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Unit string `json:"unit"`
	// Fields are stable keys. Older labels used the original display names as keys.
	Fields         []string            `json:"fields"`
	FieldNames     map[string]string   `json:"fieldNames"`
	RequiredFields map[string]bool     `json:"requiredFields"`
	FieldTypes     map[string]string   `json:"fieldTypes"`
	FieldOptions   map[string][]string `json:"fieldOptions"`
	FieldExamples  map[string]string   `json:"fieldExamples,omitempty"`
	ExpenseLabelID string              `json:"expenseLabelId"`
	IncomeLabelID  string              `json:"incomeLabelId"`
	Active         bool                `json:"active"`
}

// One versioned settings document keeps label names unique across concurrent edits.
type assetLabelSettings struct {
	ID     string       `json:"id"`
	PK     int          `json:"pk"`
	Labels []assetLabel `json:"labels"`
}

// Keep the presets in one place for first use and older settings documents.
func assetPresets() assetLabelSettings {
	return assetLabelSettings{ID: assetLabelsID, PK: 1, Labels: []assetLabel{
		{ID: "gold", Name: "Gold", Unit: "g", Active: true, Fields: []string{"Purity", "Form"},
			RequiredFields: map[string]bool{"Purity": true, "Form": true},
			FieldOptions:   map[string][]string{"Purity": {"18K", "22K", "24K"}, "Form": {"Coin", "Bar", "Jewellery"}}},
		{ID: "equity", Name: "Equity", Unit: "shares", Active: true, Fields: []string{"Ticker", "Exchange"},
			RequiredFields: map[string]bool{"Ticker": true, "Exchange": true},
			FieldOptions:   map[string][]string{"Exchange": {"NSE", "BSE"}}},
		{ID: "bond", Name: "Bond", Unit: "bonds", Active: true, Fields: []string{"Issuer", "Maturity date"},
			RequiredFields: map[string]bool{"Issuer": true}},
		{ID: "land", Name: "Land", Unit: "sq ft", Active: true, Fields: []string{"Location", "Plot number"},
			RequiredFields: map[string]bool{"Plot number": true}},
	}}
}

func (s *assetLabelSettings) find(id string) *assetLabel {
	for i := range s.Labels {
		if s.Labels[i].ID == id {
			return &s.Labels[i]
		}
	}
	return nil
}

// Rebuild the configured keys only, removing stale options or examples when
// a field changes type. Use presets only for missing legacy settings.
func (label *assetLabel) normalizeFields(preset *assetLabel) error {
	if preset != nil {
		if label.Fields == nil {
			label.Fields = preset.Fields
		}
		if label.FieldOptions == nil {
			label.FieldOptions = preset.FieldOptions
		}
		if label.RequiredFields == nil {
			label.RequiredFields = preset.RequiredFields
		}
	}
	src := *label
	label.Fields = make([]string, 0, len(src.Fields))
	label.FieldNames, label.FieldTypes = map[string]string{}, map[string]string{}
	label.FieldExamples, label.FieldOptions = map[string]string{}, map[string][]string{}
	label.RequiredFields = map[string]bool{}
	ids, names := map[string]bool{}, map[string]bool{}
	for _, key := range src.Fields {
		id := cleanText(key)
		name, ok := src.FieldNames[key]
		if !ok {
			name = id
		}
		name = cleanText(name)
		if !uniqueText(ids, id, 60) || !uniqueText(names, name, 60) {
			return fmt.Errorf("Give each asset field a distinct name up to 60 characters.")
		}
		label.Fields = append(label.Fields, id)
		label.FieldNames[id] = name
		if src.RequiredFields[key] {
			label.RequiredFields[id] = true
		}
		kind := src.FieldTypes[key]
		if kind == "lov" || (kind == "" && len(src.FieldOptions[key]) > 0) {
			kind = assetFieldDropdown
		}
		switch kind {
		case "", assetFieldValue:
			label.FieldTypes[id] = assetFieldValue
			if example := strings.TrimSpace(src.FieldExamples[key]); example != "" {
				if utf8.RuneCountInString(example) > 100 {
					return fmt.Errorf("Use up to 100 characters for the %s example.", name)
				}
				label.FieldExamples[id] = example
			}
		case assetFieldDropdown:
			label.FieldTypes[id] = kind
			seen := map[string]bool{}
			for _, raw := range src.FieldOptions[key] {
				option := cleanText(raw)
				if option == "" {
					continue
				}
				if !uniqueText(seen, option, 100) {
					return fmt.Errorf("Give %s distinct values of up to 100 characters.", name)
				}
				label.FieldOptions[id] = append(label.FieldOptions[id], option)
			}
			if len(seen) == 0 {
				return fmt.Errorf("Enter at least one dropdown choice for %s.", name)
			}
		default:
			return fmt.Errorf("Choose Value or Dropdown for %s.", name)
		}
	}
	return nil
}

func cleanText(value string) string { return strings.Join(strings.Fields(value), " ") }

func uniqueText(seen map[string]bool, value string, limit int) bool {
	key := strings.ToLower(value)
	if key == "" || seen[key] || utf8.RuneCountInString(value) > limit {
		return false
	}
	seen[key] = true
	return true
}

func settingsFailure(c *gin.Context, err error) {
	log.Printf("asset label settings: %v", err)
	if cosmosStatus(err) == http.StatusPreconditionFailed {
		c.JSON(http.StatusConflict, gin.H{"error": "Asset labels changed. Refresh and try again."})
		return
	}
	c.JSON(http.StatusServiceUnavailable, gin.H{"error": "Could not access asset labels. Check the DIM asset label container and Cosmos_DB_Asset_Label_Container."})
}

func loadAssetLabels(c *gin.Context) (assetLabelSettings, azcore.ETag, bool) {
	ctx := c.Request.Context()
	db, container := cosmosconfig.DimDatabase(), cosmosconfig.AssetLabelContainer()
	var settings assetLabelSettings
	if strings.TrimSpace(container) == "" || container == cosmosconfig.LabelContainer() || container == cosmosconfig.IncomeLabelContainer() || container == cosmosconfig.OnBehalfContainer() || container == cosmosconfig.LoginContainer() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "Set Cosmos_DB_Asset_Label_Container to a dedicated DIM container for this environment."})
		return settings, "", false
	}
	version, err := azcosmosapi.ReadDocument(ctx, db, container, assetLabelsID, &settings)
	if cosmosStatus(err) == http.StatusNotFound {
		// Create only once. Another request may have initialized the same document.
		settings = assetPresets()
		version, err = azcosmosapi.CreateDocument(ctx, db, container, settings)
		if cosmosStatus(err) == http.StatusConflict {
			settings = assetLabelSettings{}
			version, err = azcosmosapi.ReadDocument(ctx, db, container, assetLabelsID, &settings)
		}
	}
	if err != nil || version == "" || settings.ID != assetLabelsID || settings.PK != 1 || settings.Labels == nil {
		settingsFailure(c, err)
		return settings, "", false
	}
	presets := assetPresets()
	for i := range settings.Labels {
		label := &settings.Labels[i]
		if err := label.normalizeFields(presets.find(label.ID)); err != nil {
			settingsFailure(c, err)
			return settings, "", false
		}
	}
	return settings, version, true
}

func getAssetLabels(c *gin.Context) {
	settings, version, ok := loadAssetLabels(c)
	if ok {
		c.JSON(http.StatusOK, gin.H{"labels": settings.Labels, "version": version})
	}
}

func saveAssetLabel(c *gin.Context) {
	var input struct {
		Label   assetLabel `json:"label"`
		Version string     `json:"version"`
	}
	if c.ShouldBindJSON(&input) != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Enter an asset label."})
		return
	}
	label := input.Label
	label.Name = cleanText(label.Name)
	label.Unit = strings.TrimSpace(label.Unit)
	if label.Name == "" || label.Unit == "" || utf8.RuneCountInString(label.Name) > 60 || utf8.RuneCountInString(label.Unit) > 24 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Enter a label up to 60 characters and a unit up to 24 characters."})
		return
	}
	if err := label.normalizeFields(nil); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	settings, version, ok := loadAssetLabels(c)
	if !ok {
		return
	}
	if input.Version != string(version) {
		c.JSON(http.StatusConflict, gin.H{"error": "Asset labels changed. Close the form and reopen it to see the latest settings."})
		return
	}
	for _, existing := range settings.Labels {
		if existing.ID != label.ID && strings.EqualFold(existing.Name, label.Name) {
			c.JSON(http.StatusConflict, gin.H{"error": "An asset label with this name already exists."})
			return
		}
	}
	if label.ExpenseLabelID != "" && !validCashLabel(c, "buy", label.ExpenseLabelID) {
		return
	}
	if label.IncomeLabelID != "" && !validCashLabel(c, "sell", label.IncomeLabelID) {
		return
	}
	if label.ID == "" {
		label.ID = uuid.NewString()
		settings.Labels = append(settings.Labels, label)
	} else if existing := settings.find(label.ID); existing != nil {
		*existing = label
	} else {
		c.JSON(http.StatusNotFound, gin.H{"error": "Unknown asset label."})
		return
	}
	_, err := azcosmosapi.ReplaceDocumentIfMatch(c.Request.Context(), cosmosconfig.DimDatabase(), cosmosconfig.AssetLabelContainer(), assetLabelsID, settings, version)
	if err != nil {
		settingsFailure(c, err)
		return
	}
	c.JSON(http.StatusOK, label)
}
