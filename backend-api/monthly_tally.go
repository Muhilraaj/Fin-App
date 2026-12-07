package main

import (
	azcosmosapi "api/azcosmos-api"
	"api/cosmosconfig"
	"context"
	"log"
	"net/http"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/data/azcosmos"
	"github.com/gin-gonic/gin"
)

const tallyStart = "2026-01-01"

func getMonthlyTally(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	if !requireAuth(c) {
		return
	}
	month, err := time.ParseInLocation("200601", c.Query("monthYear"), transactionLocation)
	if err != nil || month.Format("2006-01-02") < tallyStart || month.After(time.Now()) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Select a month from January 2026 through the current month."})
		return
	}
	end := month.AddDate(0, 1, 0).Format("2006-01-02")
	ctx := c.Request.Context()
	income, err := tallyTotalPaise(ctx, cosmosconfig.IncomeContainer(), "Income", end)
	if err != nil {
		log.Printf("monthly tally income query: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not load income."})
		return
	}
	expenses, err := tallyTotalPaise(ctx, cosmosconfig.ExpenseContainer(), "Expense", end)
	if err != nil {
		log.Printf("monthly tally expense query: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not load expenses."})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"totalIncome":  income / 100,
		"totalExpense": expenses / 100,
		"balance":      (income - expenses) / 100,
	})
}

func tallyTotalPaise(ctx context.Context, container, field, end string) (float64, error) {
	// Older entries store rupee amounts as strings. Use the same rounding as the detail reports.
	query := "SELECT c." + field + " FROM c WHERE c.Timestamp >= @start AND c.Timestamp < @end"
	params := []azcosmos.QueryParameter{
		{Name: "@start", Value: tallyStart},
		{Name: "@end", Value: end},
	}
	var total float64
	err := azcosmosapi.ForEachItem(ctx, cosmosconfig.FactDatabase(), container, query, params, func(row map[string]interface{}) {
		total = addTransactionPaise(total, row[field])
	})
	return total, err
}
