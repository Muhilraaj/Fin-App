package main

import (
	"api/auth"
	azcosmosapi "api/azcosmos-api"
	"api/cosmosconfig"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

func getUser(c *gin.Context) {
	cookie, err := c.Cookie("token")
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	_, err = auth.ValidateToken(cookie)
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	var result = cosmosconfig.QueryOnBehalf("SELECT c['On-Behalf'], c.Relationship, c.id AS userKey FROM c")
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET")
	c.Header("Access-Control-Allow-Headers", "Content-Type")
	c.JSON(http.StatusAccepted, &result)
}

func getLabel(c *gin.Context) {
	cookie, err := c.Cookie("token")
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	_, err = auth.ValidateToken(cookie)
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}

	var result []map[string]interface{}
	includeAll := c.Query("all") == "true" || c.Query("all") == "1"
	switch c.Param("path") {
	case "/expense":
		if includeAll {
			result = cosmosconfig.ListExpenseLabels("regular")
		} else {
			result = cosmosconfig.ListActiveExpenseLabels("regular")
		}
	case "/construction":
		if includeAll {
			result = cosmosconfig.ListExpenseLabels("construction")
		} else {
			result = cosmosconfig.ListActiveExpenseLabels("construction")
		}
	case "/income":
		if includeAll {
			result = cosmosconfig.ListIncomeLabels()
		} else {
			result = cosmosconfig.ListActiveIncomeLabels()
		}
	default:
		c.JSON(http.StatusNotFound, gin.H{"error": "unknown label type"})
		return
	}

	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET")
	c.Header("Access-Control-Allow-Headers", "Content-Type")
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, result)
}

func APIPort() string {
	port := "8080"
	if val, ok := os.LookupEnv("FUNCTIONS_CUSTOMHANDLER_PORT"); ok {
		port = val
	}
	return "0.0.0.0:" + port
}

func postExpense(c *gin.Context) {
	cookie, err := c.Cookie("token")
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	_, err = auth.ValidateToken(cookie)
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	var expense = make(map[string]interface{})
	if err := c.ShouldBindJSON(&expense); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "send proper expense data"})
		return
	}
	var result = make(map[string]interface{})
	custom := ""
	if ecust := expense["Custom"]; ecust != nil {
		custom = fmt.Sprint(ecust)
		result["Custom"] = expense["Custom"]
	}

	labelKey := ""
	if val, ok := expense["Label_key"]; ok && val != nil {
		labelKey = strings.TrimSpace(fmt.Sprint(val))
	}
	if labelKey != "" {
		label := cosmosconfig.GetLabelByID(labelKey)
		if label == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label not found"})
			return
		}
		if custom == "Construction" {
			if fmt.Sprint(label["Custom"]) != "Construction" {
				c.JSON(http.StatusBadRequest, gin.H{"error": "label is not a construction label"})
				return
			}
		} else if val, ok := label["Custom"]; ok && val != nil && fmt.Sprint(val) == "Construction" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label is not a regular expense label"})
			return
		}
		if !cosmosconfig.IsLabelActive(label) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label is inactive"})
			return
		}
		result["Label_key"] = labelKey
	} else {
		l1 := fmt.Sprint(expense["L1"])
		l2 := fmt.Sprint(expense["L2"])
		l3 := fmt.Sprint(expense["L3"])
		labels := cosmosconfig.FindExpenseLabelByPath(l1, l2, l3, custom)
		if len(labels) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label path not found"})
			return
		}
		label := labels[0]
		if !cosmosconfig.IsLabelActive(label) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label is inactive"})
			return
		}
		result["Label_key"] = label["id"]
	}
	result["Expense"] = expense["Expense"]
	result["Expense_Note"] = expense["Expense_Note"]
	parsedTime, err := time.Parse(transactionInputTimestampLayout, fmt.Sprint(expense["Timestamp"]))
	if err != nil {
		fmt.Print(err)
		panic(err)
	}
	result["Timestamp"] = parsedTime.Format(transactionTimestampLayout)
	onBehalfName := strings.TrimSpace(fmt.Sprint(expense["Onbehalf"]))
	userKey := strings.TrimSpace(fmt.Sprint(expense["User_key"]))
	if onBehalfName == "" || onBehalfName == "*" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "on-behalf user is required"})
		return
	}
	if userKey == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "User_key is required"})
		return
	}
	onBehalfUser := cosmosconfig.GetOnBehalfByID(userKey)
	if onBehalfUser == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "on-behalf user not found"})
		return
	}
	if strings.TrimSpace(fmt.Sprint(onBehalfUser["On-Behalf"])) != onBehalfName {
		c.JSON(http.StatusBadRequest, gin.H{"error": "on-behalf user does not match"})
		return
	}
	result["User_key"] = userKey
	result["id"] = transactionID(parsedTime, fmt.Sprint(result["Label_key"]), userKey)
	result["pk"] = 1

	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "POST")
	c.Header("Access-Control-Allow-Headers", "Content-Type")
	if !transactionDestinationAvailable(c, cosmosconfig.ExpenseContainer(), "Expense", "", transactionKeyFor(result, "Expense")) {
		return
	}
	result["CreatedAt"] = time.Now().UTC().Format(time.RFC3339Nano)
	err = cosmosconfig.CreateExpense(result)
	if err != nil {
		fmt.Print(err)
		c.JSON(http.StatusBadRequest, gin.H{"error": "send proper expense data"})
		return
	}
}

func postIncome(c *gin.Context) {
	cookie, err := c.Cookie("token")
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	_, err = auth.ValidateToken(cookie)
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	var income = make(map[string]interface{})
	if err := c.ShouldBindJSON(&income); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "send proper income data"})
		return
	}
	var result = make(map[string]interface{})
	result["Income"] = income["Income"]
	result["Income_Note"] = income["Income_Note"]
	parsedTime, err := time.Parse(transactionInputTimestampLayout, fmt.Sprint(income["Timestamp"]))
	if err != nil {
		fmt.Print(err)
		panic(err)
	}
	result["Timestamp"] = parsedTime.Format(transactionTimestampLayout)

	labelKey := ""
	if val, ok := income["Label_key"]; ok && val != nil {
		labelKey = strings.TrimSpace(fmt.Sprint(val))
	}
	if labelKey != "" {
		label := cosmosconfig.GetIncomeLabelByID(labelKey)
		if label == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label not found"})
			return
		}
		if !cosmosconfig.IsLabelActive(label) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label is inactive"})
			return
		}
		result["Label_key"] = labelKey
	} else {
		l1 := fmt.Sprint(income["L1"])
		l2 := fmt.Sprint(income["L2"])
		labels := cosmosconfig.FindIncomeLabelByPath(l1, l2)
		if len(labels) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label path not found"})
			return
		}
		label := labels[0]
		if !cosmosconfig.IsLabelActive(label) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "label is inactive"})
			return
		}
		result["Label_key"] = label["id"]
	}
	result["id"] = transactionID(parsedTime, fmt.Sprint(result["Label_key"]), "")
	result["pk"] = 1

	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "POST")
	c.Header("Access-Control-Allow-Headers", "Content-Type")
	if !transactionDestinationAvailable(c, cosmosconfig.IncomeContainer(), "Income", "", transactionKeyFor(result, "Income")) {
		return
	}
	result["CreatedAt"] = time.Now().UTC().Format(time.RFC3339Nano)
	err = cosmosconfig.CreateIncome(result)
	if err != nil {
		fmt.Print(err)
		c.JSON(http.StatusBadRequest, gin.H{"error": "send proper income data"})
		return
	}
}

func postJWT(c *gin.Context) {
	//fmt.Println(c.Request.Header.Get("Origin"))
	var login = make(map[string]interface{})
	if err := c.ShouldBindJSON(&login); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "send login credentials"})
		return
	}
	query := fmt.Sprintf("select c['name'],c['user-id'],c['mail-id'] from c where c['user-id']='%s' and c['password']='%s'", login["user-id"], login["password"])
	data := cosmosconfig.QueryLogin(query)
	//origin := c.Request.Header.Get("Origin")
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "POST")
	c.Header("Access-Control-Allow-Headers", "Content-Type,*")
	c.Header("Access-Control-Allow-Credentials", "true")
	c.Header("Access-Control-Expose-Headers", "*, Authorization")
	//origin, _ := url.Parse(c.Request.Header.Get("Origin"))
	istLocation, _ := time.LoadLocation("Asia/Kolkata")
	currentTime := time.Now().In(istLocation)

	if len(data) == 1 {
		data[0]["datetime"] = currentTime.Add(30 * time.Minute)
		token := auth.GenerateToken(data[0])
		cookie := http.Cookie{
			Name:  "token",
			Value: token,
			//Domain:   origin.Hostname(),
			HttpOnly: true,
			Secure:   true,
			Path:     "/",
			SameSite: http.SameSiteNoneMode,
		}
		cookie.Expires = currentTime.Add(30 * time.Minute)
		http.SetCookie(c.Writer, &cookie)
		c.JSON(http.StatusOK, gin.H{"message": "Login successful", "expiryMinutes": 30})
		return
	}
	c.JSON(http.StatusForbidden, gin.H{"error": "incorrect login credentials"})
}

func checkToken(c *gin.Context) {
	cookie, err := c.Cookie("token")
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET")
	c.Header("Access-Control-Allow-Headers", "Content-Type")
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	_, err = auth.ValidateToken(cookie)
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "Cookie Present"})
}

func getExpense(c *gin.Context) {
	cookie, err := c.Cookie("token")
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	_, err = auth.ValidateToken(cookie)
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	var filters = c.Request.URL.Query()
	var expenseQuery = "SELECT c.Expense, c.Expense_Note, c.Label_key, c.User_key, c.Timestamp, c.CreatedAt, c.AssetId, c.id AS transactionId, c.Label_key AS labelId, c.User_key AS onBehalfId, c._etag AS version FROM c WHERE IS_DEFINED(c.Label_key)"
	if v := filters["custom"]; v != nil {
		expenseQuery = fmt.Sprintf("%s AND c.Custom = '%s'", expenseQuery, v[0])
	} else {
		expenseQuery = fmt.Sprintf("%s AND NOT IS_DEFINED(c['Custom'])", expenseQuery)
	}
	var labelQuery = "SELECT c['id'],c['L1'],c['L2'],c['L3'] FROM c"
	var flagExpenseQuery = false
	//add filter to the query
	if v := filters["monthYear"]; v != nil {
		year := v[0][0:4]
		month := v[0][4:6]
		expenseQuery = fmt.Sprintf("%s and c.Timestamp >= '%s-%s-01' and c.Timestamp<='%s-%s-31 23:59:59'", expenseQuery, year, month, year, month)
		flagExpenseQuery = true
	}
	if v := filters["L3"]; v != nil {
		labelQuery = fmt.Sprintf("%s WHERE c.L3 = '%s'", labelQuery, v[0])
	} else if v := filters["L2"]; v != nil {
		labelQuery = fmt.Sprintf("%s WHERE c.L2 = '%s'", labelQuery, v[0])
	} else if v := filters["L1"]; v != nil {
		labelQuery = fmt.Sprintf("%s WHERE c.L1 = '%s'", labelQuery, v[0])
	}
	if v := filters["userKey"]; v != nil {
		if !flagExpenseQuery {
			expenseQuery = fmt.Sprintf("%s and c.User_key = '%s'", expenseQuery, v[0])
		} else {
			expenseQuery = fmt.Sprintf("%s and c.User_key = '%s'", expenseQuery, v[0])
		}
	}
	expenseQuery = fmt.Sprintf("%s order by c.Timestamp", expenseQuery)
	expense := cosmosconfig.QueryExpense(expenseQuery)
	label := cosmosconfig.QueryLabel(labelQuery)
	on_behalf := cosmosconfig.QueryOnBehalf("SELECT c['id'],c['On-Behalf'] FROM c")
	finalData := azcosmosapi.InnerJoin(azcosmosapi.InnerJoin(&expense, &label, "Label_key", "id"), &on_behalf, "User_key", "id")
	totalExpense := reportTransactionTotal(*finalData, "Expense")
	var result = map[string]interface{}{"data": finalData, "totalExpense": totalExpense}
	c.JSON(http.StatusAccepted, &result)
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET")
	c.Header("Access-Control-Allow-Headers", "Content-Type")
}

func getIncome(c *gin.Context) {
	cookie, err := c.Cookie("token")
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	_, err = auth.ValidateToken(cookie)
	if err != nil {
		fmt.Println(err)
		c.JSON(http.StatusUnauthorized, make(map[string]interface{}))
		return
	}
	var filters = c.Request.URL.Query()
	var incomeQuery = "SELECT c.Income, c.Income_Note, c.Label_key, c.Timestamp, c.CreatedAt, c.AssetId, c.id AS transactionId, c.Label_key AS labelId, c._etag AS version FROM c WHERE IS_DEFINED(c.Label_key)"
	var labelQuery = "SELECT c['id'],c['L1'],c['L2'],c['L3'] FROM c"
	//add filter to the query
	if v := filters["monthYear"]; v != nil {
		month, err := time.Parse("200601", v[0])
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "monthYear must be a valid month in YYYYMM format"})
			return
		}
		incomeQuery = fmt.Sprintf("%s AND c.Timestamp >= '%s' AND c.Timestamp < '%s'", incomeQuery, month.Format("2006-01-02"), month.AddDate(0, 1, 0).Format("2006-01-02"))
	}
	if v := filters["L2"]; v != nil {
		labelQuery = fmt.Sprintf("%s Where c.L2 = '%s'", labelQuery, v[0])
	} else if v := filters["L1"]; v != nil {
		labelQuery = fmt.Sprintf("%s Where c.L1 = '%s'", labelQuery, v[0])
	}
	incomeQuery = fmt.Sprintf("%s order by c.Timestamp", incomeQuery)
	income := cosmosconfig.QueryIncome(incomeQuery)
	label := cosmosconfig.QueryIncomeLabel(labelQuery)
	finalData := azcosmosapi.InnerJoin(&income, &label, "Label_key", "id")
	totalIncome := reportTransactionTotal(*finalData, "Income")
	var result = map[string]interface{}{"data": finalData, "totalIncome": totalIncome}
	c.JSON(http.StatusAccepted, &result)
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET")
	c.Header("Access-Control-Allow-Headers", "Content-Type")
}

func main() {
	route := gin.Default()
	route.Use(func(c *gin.Context) {
		// Check if the request method is OPTIONS
		if c.Request.Method == http.MethodOptions {
			// Set the necessary headers for CORS (Cross-Origin Resource Sharing)
			//origin := c.Request.Header.Get("Origin")
			c.Header("Access-Control-Allow-Origin", "*")
			c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			c.Header("Access-Control-Allow-Headers", "Content-Type, If-Match,*")
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Access-Control-Expose-Headers", "*, Authorization")
			c.AbortWithStatus(http.StatusOK)
		} else {
			// Continue processing other requests
			c.Next()
		}
	})
	route.GET("api/user", getUser)
	route.GET("api/checkCookie", checkToken)
	route.GET("api/labels/*path", getLabel)
	registerAdminLabelRoutes(route)
	registerAdminOnBehalfRoutes(route)
	registerAssetRoutes(route)
	route.POST("api/expense", postExpense)
	route.GET("api/expense", getExpense)
	route.GET("api/income", getIncome)
	route.GET("api/monthlyTally", getMonthlyTally)
	route.GET("api/analytics", getAnalytics)
	route.POST("api/income", postIncome)
	expenseMutation := mutateTransaction("Expense", cosmosconfig.ExpenseContainer)
	incomeMutation := mutateTransaction("Income", cosmosconfig.IncomeContainer)
	route.PATCH("api/expense/:id", expenseMutation)
	route.DELETE("api/expense/:id", expenseMutation)
	route.PATCH("api/income/:id", incomeMutation)
	route.DELETE("api/income/:id", incomeMutation)
	route.POST("api/login", postJWT)
	port_info := APIPort()
	fmt.Println("Starting custom handler on", port_info)
	route.Run(port_info)
	log.Println("API is up & running - ")
}
