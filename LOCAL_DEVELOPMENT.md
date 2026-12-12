# MyFinApp local development

Start the Go API and React development server on Windows. Always run the reverse proxy in Docker Desktop. Open [MyFinApp sign-in](http://localhost:8081/page/login) through the proxy. It forwards `/api/*` to the Go API on port `8080` and page and asset requests to React on port `3000`.

Use Go, Node.js with npm, and Docker Desktop running Linux containers. Start each terminal from the repository root. Create `backend-api/local.settings.json` with your development settings under `Values` before starting the API. Signing in and working with transactions requires access to the configured Azure Cosmos DB and a MyFinApp account. Changes made through the app are saved to the configured database.

## Explore income and expenses

Open [Overview → Analytics](http://localhost:8081/page/analytics) after signing in. Select **Expenses** or **Income** to change the trend, category shares and detailed comparison together. Expand a category to see the underlying labels. **Biggest change (₹)** ranks categories by the absolute difference between the two periods, including categories that disappeared.

Totals and trends use net amounts. The donut and breakdown calculate each share from positive entries before expense refunds or income reversals. Negative entries appear separately, including those in a category with positive entries. When there are no positive entries, shares are undefined. **Posted directly** accounts for entries recorded at the parent level alongside more specific labels.

Dates follow Indian Standard Time. **Monthly** compares the selected month with the preceding month. For the current month the comparison stops on the same day of the preceding month or its last day if shorter. **YTD** compares January 1 through today's month and day in the selected year with the equivalent interval one year earlier. **Yearly** compares two completed calendar years.

The read-only `GET /api/analytics` endpoint uses the existing transaction and label containers. It accepts `period=monthly&date=YYYY-MM`, `period=ytd&date=YYYY` or `period=yearly&date=YYYY`. All amounts in the response are in paise. Analytics excludes expenses marked `Custom = Construction` from both the selected and previous periods. Linked asset transactions remain included. Monthly Tally still includes construction costs. Entries without a matching label appear under **Uncategorised**.

## Set up Assets

Create a dedicated Cosmos DB for NoSQL container in the configured Fact database with partition key path `/pk`. The API uses numeric partition value `1`. Set `Cosmos_DB_Assets_Container` in the `Values` section of `backend-api/local.settings.json` to its name, for example `Assets_Test`. Restart the Go API after changing settings. Set the same key in each deployed Function App, using a separate container per environment. Without this setting only the Assets feature is unavailable.

Create `Assets_Label_Dev` in the DIM database with partition key `/pk`. This is the default when using `Label_Dev`. For other environments set `Cosmos_DB_Asset_Label_Container` to the corresponding dedicated container. The first authenticated request for labels initializes a single versioned `asset-labels` settings document with Gold, Equity, Bond and Land. Subsequent requests preserve your edits.

In [Settings → Asset labels](http://localhost:8081/page/manageAssetLabels), configure each type's unit, detail fields and default expense and income labels. For each detail, select **Value** for free text with an optional example, or **Dropdown** and enter one choice per line. Purchases require an active expense default. Sales require an active income default. Changes apply to future entries. Pending entries retain their original posting details.

Use **Required on purchase** to decide which details buyers must enter when starting a holding. The defaults are Purity and Form for Gold, Ticker and Exchange for Equity, Issuer for Bond, and Plot number for Land. Existing holdings can still be bought or sold when a newly required field is missing. Rename a detail in place to keep its link to existing holdings. Removing it and adding a new field gives it a new ID.

In [Reports → Assets](http://localhost:8081/page/assets), **Add asset** and **Buy** open the purchase form. Choose the asset type and enter details, quantity, total price, fees, date and recipient. The first purchase creates the holding. Matching type, unit and details share an average cost. Use distinct details for separate investments, such as different equity tickers. Use Buy on an existing card to add to that specific holding. Sales post proceeds less fees to Income. Purchases post cost including fees to Expense. Monthly Tally includes these amounts for dates in its reporting period. Avoid re-entering existing gold transactions that will be linked later.

The dashboard calculates remaining cost and realised profit using weighted average cost in transaction date order (IST). Entries at the same time use insertion order. Backdated trades can change later gains. Each asset stores its trade history in one document, intended for personal holdings with occasional trades.

Under **Assets → History**, select **Edit** or **Delete** within seven days of the original save. Edits can change the date, quantity, amount, fees, note and purchase recipient. Deleting a trade also deletes its linked expense or income. Both actions recalculate later sales and are blocked if a sale would exceed the quantity held. Deleting the last trade removes the holding. Linked entries remain read-only in the cash reports.

If a save is interrupted, refresh Assets and use **Finish transaction** on the pending entry. If another cash entry took the same timestamp, label and purchase recipient, the app cancels the pending change. Check the cash report before recording the trade again. Cash reports can reflect an interrupted write before the holding is updated.

## Start everything from one terminal

Run this from a Windows PowerShell with access to Docker Desktop.

```powershell
.\scripts\Start-Local.ps1
```

The launcher starts the API and React on Windows, runs the reverse proxy in Docker, and opens the sign-in page once both startup checks pass. Keep the terminal open and press `Ctrl+C` there to stop the services it started. Use the steps below to start or diagnose each service individually.

## 1. Start the Go API

```powershell
Set-Location .\backend-api
$settings = Get-Content -LiteralPath local.settings.json -Raw | ConvertFrom-Json
if (-not $settings.Values) { throw 'local.settings.json must contain Values' }
foreach ($setting in $settings.Values.PSObject.Properties) {
    Set-Item -LiteralPath ('Env:' + $setting.Name) -Value ([string]$setting.Value)
}
$env:FUNCTIONS_CUSTOMHANDLER_PORT = '8080'
go run .
```

Wait for the API to report that it is listening on port `8080`.

## 2. Start React

Run `npm.cmd ci` on a fresh checkout or when `package-lock.json` changes.

```powershell
Set-Location .\front-end
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency install failed' }
$env:HOST = '0.0.0.0'
$env:PORT = '3000'
$env:BROWSER = 'none'
$env:REACT_APP_API_URL = 'http://localhost:8081'
npm.cmd start
```

Wait for React to finish compiling. Use the proxy URL in the browser so the sign-in page and API share the same origin.

## 3. Start the reverse proxy in Docker

From the repository root, build the existing proxy image and run it as a container. The proxy listens on port `443` inside the container. Docker publishes it as HTTP on port `8081` on Windows. The container reaches both Windows services via `host.docker.internal`.

```powershell
docker build --tag myfinapp-reverse-proxy:local .\reverseProxy
if ($LASTEXITCODE -ne 0) { throw 'Reverse proxy image build failed' }
docker run --detach --rm --name myfinapp-reverse-proxy `
    --publish 127.0.0.1:8081:443 `
    --env FRONTEND_URL=http://host.docker.internal:3000 `
    --env BACKEND_URL=http://host.docker.internal:8080 `
    myfinapp-reverse-proxy:local
```

Keep the Go and React terminals running while using the app. Stop them with `Ctrl+C` and stop the container with `docker stop myfinapp-reverse-proxy`.

## Verify startup

Run these read-only checks in the Docker terminal. Reuse the existing container and services if both checks pass.

```powershell
curl.exe --noproxy '*' -sS --max-time 5 -o NUL -w 'Frontend through proxy: %{http_code}\n' http://localhost:8081/page/login
curl.exe --noproxy '*' -sS --max-time 5 -o NUL -w 'API through proxy: %{http_code}\n' http://localhost:8081/api/checkCookie
```

- **Frontend `200`** means the proxy reached React and served the sign-in page.
- **API `401`** is expected without a session cookie. It confirms that the proxy reached the Go API. Signing in with your account verifies the full login flow.

## Troubleshooting

- **Docker returns `Access is denied`.** Run `docker version` from a regular Windows PowerShell terminal with access to Docker Desktop. Check that it prints a server version before building the image.
- **Proxy returns `502`.** Run `docker logs myfinapp-reverse-proxy`. Check that React and the Go API are listening on ports `3000` and `8080` and that both upstream URLs use `host.docker.internal`.
- **Port is already in use.** Check for a listener with `netstat -ano -p tcp`. Reuse it if the startup checks pass for MyFinApp.
- **The page loads but sign-in fails.** Check the Go API log, confirm the local Cosmos DB and RSA settings, and open the app using the `localhost` proxy URL above.
