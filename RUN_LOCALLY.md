# Running WeatherNow Locally

This guide explains how to run both the **WeatherNow** frontend and the Python AWS Lambda backend (`lambda_function.py`) locally on your computer for testing.

## Prerequisites

- **Python 3.10+** (already installed at `C:\Users\sriji\AppData\Local\Programs\Python\Python313\python.exe`)
- An active **OpenWeatherMap API key** (Free tier works)

> **Security Note:** Never hardcode your API key inside `index.html`, `script.js`, `config.js`, or `lambda_function.py`, and never commit a real `.env` file to GitHub.

---

## Step 1: Open PowerShell in the Project Folder

```powershell
cd "$env:USERPROFILE\Downloads\WeatherNow"
```

---

## Step 2: Set Your Environment Variables (Current Session Only)

Replace `YOUR_OPENWEATHER_API_KEY` with your OpenWeatherMap API key:

```powershell
$env:OPENWEATHER_API_KEY="YOUR_OPENWEATHER_API_KEY"
$env:ALLOWED_ORIGIN="http://127.0.0.1:8080"
```

---

## Step 3: Start the Local Server

Run `local_server.py` using Python:

```powershell
& "C:\Users\sriji\AppData\Local\Programs\Python\Python313\python.exe" local_server.py
```

*(If `python` or `py` is in your PATH, `python local_server.py` also works.)*

You should see:

```text
WeatherNow local server running at http://127.0.0.1:8080
```

---

## Step 4: Test in Your Browser

Open **`http://127.0.0.1:8080`** in your browser and verify:

1. **Search any place worldwide:** Try cities, towns, or `Place, Country` queries (for example `Durgapur`, `Siliguri`, `Paris`, `Austin, US`).
2. **Use my location:** Click **Use my location** and allow browser location permission to test coordinate lookup (`?lat=...&lon=...`).
3. **Unit toggle:** Switch between **°C** and **°F**.
4. **Severe-weather alerts:** Click the bottom-right alert button (`No alert` / `Alert`) to inspect the 48-hour outlook popup.
5. **Error handling:** Search an invalid place name and confirm an error banner appears without breaking the page.
6. **Legal pages & favicon:** Confirm the browser tab icon loads and open **Privacy Policy** (`privacy.html`) and **Terms and Conditions** (`terms.html`) from the footer.

To stop the server, press **`Ctrl + C`** in PowerShell.

---

## Troubleshooting

- **Port `8080` is already in use:** Run on another port:
  ```powershell
  $env:PORT="8081"
  $env:ALLOWED_ORIGIN="http://127.0.0.1:8081"
  & "C:\Users\sriji\AppData\Local\Programs\Python\Python313\python.exe" local_server.py
  ```
  Then open `http://127.0.0.1:8081`.
- **`Weather API key is not configured` (HTTP 500):** Make sure `$env:OPENWEATHER_API_KEY` is set in the **same** PowerShell window before starting `local_server.py`.
- **`Weather service is temporarily unavailable` (HTTP 502):** Check your internet connection and verify your OpenWeatherMap API key is active (new keys can take 10 to 30 minutes to activate).

---

## AWS Deployment Reminder

When uploading frontend files to Amazon S3 (see `DEPLOYMENT.md`), upload **only** the 8 website files (`index.html`, `style.css`, `script.js`, `config.js`, `privacy.html`, `terms.html`, `favicon.svg`, `favicon.ico`). Do **not** upload `local_server.py` or `RUN_LOCALLY.md` to your public S3 bucket.
