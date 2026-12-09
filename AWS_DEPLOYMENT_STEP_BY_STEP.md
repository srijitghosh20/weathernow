# WeatherNow: Step-by-Step AWS Management Console Deployment Guide (No SSL Certificate)

This guide explains **every click and exact configuration value** to host **WeatherNow** on AWS using only the **AWS Management Console**, **Amazon S3**, **Amazon API Gateway**, and **AWS Lambda** (without any custom SSL certificate or ACM setup).

> Architecture visual: see [`architecture-diagram.png`](architecture-diagram.png) in this folder.

---

## Architecture Summary

1. **Frontend (Amazon S3 Static Website Hosting):** Serves `index.html`, `style.css`, `script.js`, `config.js`, `privacy.html`, `terms.html`, `favicon.svg`, and `favicon.ico` over HTTP.
2. **Backend API (Amazon API Gateway HTTP API):** Exposes `GET /api/weather` over HTTPS with CORS and rate throttling.
3. **Serverless Compute (AWS Lambda):** Runs `lambda_function.py` (Python 3.12), reads `OPENWEATHER_API_KEY` from encrypted Lambda environment variables, queries OpenWeatherMap (Current, 5-Day Forecast, and Geocoding fallback), computes 48-hour alerts, and returns formatted JSON.
4. **Monitoring & Permissions (IAM + CloudWatch):** Least-privilege `AWSLambdaBasicExecutionRole` and 14-day log retention.

---

## Step 1: Prepare Your OpenWeatherMap API Key

1. Sign in at [OpenWeatherMap](https://openweathermap.org/api) and open **My API Keys**.
2. Create a fresh API key (or copy an active key). New keys can take **10 to 30 minutes** to activate.
3. **Never** paste your API key into `index.html`, `script.js`, `config.js`, or upload a `.env` file to S3 or GitHub.

---

## Step 2: Create and Configure the AWS Lambda Function

1. Sign in to the **AWS Management Console**.
2. In the top-right region selector, choose the region closest to your users, for example **`Asia Pacific (Mumbai) ap-south-1`** or **`US East (N. Virginia) us-east-1`**.
   > Remember this region! Create API Gateway and S3 in the **same region**.
3. Open **Lambda** -> click **Create function**.
4. Select **Author from scratch** and enter:
   - **Function name:** `weathernow-fetcher`
   - **Runtime:** `Python 3.12` (or `Python 3.13`)
   - **Architecture:** `x86_64`
   - **Permissions -> Execution role:** `Create a new role with basic Lambda permissions`
5. Click **Create function**.

### 2A. Upload Backend Code
1. Go to the **Code** tab.
2. Click **Upload from** -> **.zip file**.
3. Click **Upload**, select **`lambda_function.zip`** from your `WeatherNow` folder, and click **Save**.
4. Scroll down to **Runtime settings** and verify:
   - **Handler:** `lambda_function.lambda_handler`
   *(If it says anything else, click **Edit**, set it to `lambda_function.lambda_handler`, and click **Save**.)*

### 2B. Configure Memory & Timeout
1. Go to the **Configuration** tab -> **General configuration** -> click **Edit**.
2. Set:
   - **Memory:** `128 MB`
   - **Ephemeral storage:** `512 MB` (default)
   - **Timeout:** `0 min` `15 sec`
3. Click **Save**.

### 2C. Set Environment Variables (Securing Your API Key)
1. In **Configuration** -> **Environment variables** -> click **Edit**.
2. Click **Add environment variable** twice and enter:
   - Key: `OPENWEATHER_API_KEY` | Value: *(paste your OpenWeatherMap API key)*
   - Key: `ALLOWED_ORIGIN` | Value: `*` *(temporary for initial testing; you will change this to your S3 website URL in Step 5)*
3. Click **Save**.

### 2D. Test Lambda Directly
1. Go to the **Test** tab -> select **Create new event**.
2. **Event name:** `TestDurgapur`
3. **Event JSON:** replace everything with:
   ```json
   {
     "requestContext": { "http": { "method": "GET" } },
     "queryStringParameters": { "city": "Durgapur" }
   }
   ```
4. Click **Save**, then click **Test**.
5. Expand **Execution result** and verify:
   - `"statusCode": 200`
   - `"body"` contains live JSON weather data for `Durgapur`.
6. *(Optional Free-Tier housekeeping)*: Open **CloudWatch** -> **Log groups** -> `/aws/lambda/weathernow-fetcher` -> **Actions** -> **Edit retention setting** -> **`14 days (2 weeks)`** -> **Save**.

---

## Step 3: Create and Configure Amazon API Gateway (HTTP API)

1. Open **API Gateway** in the **same AWS region** as your Lambda function.
2. Click **Create API**.
3. Find **HTTP API** (not REST API) and click **Build**.

### 3A. Add Lambda Integration
1. Under **Integrations**, click **Add integration**:
   - **Integration type:** `Lambda`
   - **AWS Region:** *(your region, e.g. `ap-south-1`)*
   - **Lambda function:** `weathernow-fetcher`
2. **API name:** `weathernow-api`
3. Click **Next**.

### 3B. Configure Route
1. Set:
   - **Method:** `GET`
   - **Resource path:** `/api/weather`
   - **Integration target:** `weathernow-fetcher`
2. Click **Next**.

### 3C. Configure Stage
1. Keep:
   - **Stage name:** `$default`
   - **Auto-deploy:** `Enabled` (toggle ON)
2. Click **Next**, review the summary, and click **Create**.

### 3D. Configure CORS
1. In the left sidebar under **Develop**, click **CORS**.
2. Click **Configure** and enter:
   - **Access-Control-Allow-Origin:** `*` *(temporary for testing; update to your S3 website URL in Step 5)*
   - **Access-Control-Allow-Headers:** type `content-type` (press Add) and `accept` (press Add)
   - **Access-Control-Allow-Methods:** check **`GET`** and **`OPTIONS`**
   - **Max-Age:** `3600`
3. Click **Save**.

### 3E. Configure Rate Throttling (Protects OpenWeatherMap Quota)
1. In the left sidebar under **Protect**, click **Throttling**.
2. Select stage **`$default`** and click **Edit** (or select the `GET /api/weather` route):
   - **Rate limit:** `10` (requests per second)
   - **Burst limit:** `20`
3. Click **Save**.

### 3F. Copy & Test Your Invoke URL
1. In the left sidebar, click **weathernow-api** (top overview) and copy the **Invoke URL**, for example:
   ```text
   https://abc123def4.execute-api.ap-south-1.amazonaws.com
   ```
2. Test it directly in your browser:
   - `https://abc123def4.execute-api.ap-south-1.amazonaws.com/api/weather?city=Durgapur` -> should display live JSON.
   - `https://abc123def4.execute-api.ap-south-1.amazonaws.com/api/weather?city=InvalidCityXYZ999` -> should return `{"error": "Place not found. Check the spelling or include a country code."}`.

---

## Step 4: Host the Frontend on Amazon S3 (Static Website Hosting)

### 4A. Point `config.js` to Your API Gateway Invoke URL
1. Open **`config.js`** in your `WeatherNow` folder with any text editor (like Notepad or VS Code).
2. Replace `'/api/weather'` with your full API Gateway Invoke URL + `/api/weather`:
   ```javascript
   window.WEATHERNOW_CONFIG = {
     apiUrl: 'https://abc123def4.execute-api.ap-south-1.amazonaws.com/api/weather',
   };
   ```
   *(Replace `abc123def4.execute-api.ap-south-1.amazonaws.com` with your own Invoke URL from Step 3F, with no trailing slash.)*
3. Save `config.js`.

### 4B. Create the S3 Bucket
1. Open **Amazon S3** in the **same AWS region**.
2. Click **Create bucket**.
3. Configure:
   - **Bucket type:** `General purpose`
   - **Bucket name:** a globally unique lowercase name (for example `weathernow-srijit-2026`)
   - **Object Ownership:** `ACLs disabled (recommended)`
   - **Block Public Access settings for this bucket:**
     - **Uncheck** `Block all public access`
     - Check the yellow warning acknowledgment box: *I acknowledge that the current settings might result in this bucket and the objects within becoming public.*
   - **Bucket Versioning:** `Disable`
   - **Default encryption:** `Server-side encryption with Amazon S3 managed keys (SSE-S3)`
4. Click **Create bucket**.

### 4C. Enable Static Website Hosting
1. Open your newly created bucket.
2. Go to the **Properties** tab and scroll all the way to the bottom to **Static website hosting**.
3. Click **Edit**:
   - **Static website hosting:** `Enable`
   - **Hosting type:** `Host a static website`
   - **Index document:** `index.html`
   - **Error document:** `index.html`
4. Click **Save changes**.
5. Scroll back to **Static website hosting** and copy your **Bucket website endpoint**, for example:
   ```text
   http://weathernow-srijit-2026.s3-website.ap-south-1.amazonaws.com
   ```
   *(Keep this exact `http://...` URL with no trailing slash for Step 5.)*

### 4D. Add Public Read Bucket Policy
1. Go to the **Permissions** tab -> scroll to **Bucket policy** -> click **Edit**.
2. Paste the following JSON, replacing **`YOUR-BUCKET-NAME`** with your exact bucket name:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "PublicReadGetObject",
         "Effect": "Allow",
         "Principal": "*",
         "Action": "s3:GetObject",
         "Resource": "arn:aws:s3:::YOUR-BUCKET-NAME/*"
       }
     ]
   }
   ```
3. Click **Save changes**.

### 4E. Upload Only the 8 Frontend Files
1. Go to the **Objects** tab -> click **Upload** -> **Add files**.
2. Select **only** these 8 files from your `WeatherNow` folder:
   - `index.html`
   - `style.css`
   - `script.js`
   - `config.js`
   - `privacy.html`
   - `terms.html`
   - `favicon.svg`
   - `favicon.ico`
   *(Do **not** upload `lambda_function.py`, `lambda_function.zip`, `lamda.py.txt`, `local_server.py`, `.env.example`, `.gitignore`, `README.md`, `RUN_LOCALLY.md`, `DEPLOYMENT.md`, `AWS_DEPLOYMENT_STEP_BY_STEP.md`, or `architecture-diagram.png`.)*
3. Click **Upload** and wait for `Upload succeeded`.

---

## Step 5: Lock Down CORS to Your S3 Website URL

Replace the temporary `*` origin with your exact S3 website URL so only your website is allowed in browser CORS:

1. **Update Lambda:**
   - Open **Lambda -> `weathernow-fetcher` -> Configuration -> Environment variables -> Edit**.
   - Change `ALLOWED_ORIGIN` from `*` to your exact S3 website endpoint (no trailing slash), for example:
     `http://weathernow-srijit-2026.s3-website.ap-south-1.amazonaws.com`
   - Click **Save**.
2. **Update API Gateway:**
   - Open **API Gateway -> `weathernow-api` -> CORS -> Configure**.
   - Remove `*` from **Access-Control-Allow-Origin** and add your exact S3 website endpoint:
     `http://weathernow-srijit-2026.s3-website.ap-south-1.amazonaws.com`
   - Click **Save**.

---

## Step 6: End-to-End Verification Checklist

Open your S3 **Bucket website endpoint** (`http://<bucket>.s3-website.<region>.amazonaws.com`) in a browser and check:

1. **Favicon & Layout:** Browser tab displays the WeatherNow icon, and page loads with zero broken styles.
2. **Place Search:** Search for `Durgapur`, `Siliguri`, `Paris`, or `Austin, US`:
   - Current temperature, humidity, wind, visibility, pressure, sunrise/sunset, 24-hour strip, 5-day forecast, and weather highlights populate with live values.
3. **Alerts Popup:** Click the bottom-right alert button (`No alert` or `Alert`) and verify the 48-hour outlook opens and dismisses cleanly.
4. **Error Handling:** Search `InvalidCityXYZ999` and verify a clear error banner appears without breaking the page.
5. **Unit Toggle:** Switch between **°C** and **°F** and verify values convert accurately.
6. **Legal Pages:** Click **Privacy Policy** (`privacy.html`) and **Terms and Conditions** (`terms.html`) from the footer and confirm both load cleanly.
7. **Browser DevTools (`F12` -> Console & Network):** Confirm zero CORS errors and zero 404 errors.

> **Note on "Use my location":** Modern browsers block GPS/Geolocation on plain `http://` pages (S3 Static Website Hosting is HTTP-only). Searching any city, town, or locality by name works 100% over HTTP. If you ever want free HTTPS without buying or configuring an SSL certificate, you can place **Amazon CloudFront** in front of your S3 bucket using its built-in **Default CloudFront Certificate (`https://dxxxx.cloudfront.net`)** and update `ALLOWED_ORIGIN` to that `https://dxxxx.cloudfront.net` URL.

---

## Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| Browser Console shows `CORS policy: No 'Access-Control-Allow-Origin'` | `ALLOWED_ORIGIN` or API Gateway CORS URL has a trailing `/`, uses `https://` instead of `http://`, or still says something else | Set both Lambda `ALLOWED_ORIGIN` and API Gateway CORS to exact `http://<bucket>.s3-website.<region>.amazonaws.com` with no trailing slash |
| API returns `500` (`Weather API key is not configured`) | `OPENWEATHER_API_KEY` is missing or blank in Lambda | Check Lambda -> Configuration -> Environment variables |
| API returns `502` (`Weather service is temporarily unavailable`) | OpenWeatherMap key is new/inactive or invalid | Wait 10 to 30 minutes for a new key to activate, or check CloudWatch Logs under `/aws/lambda/weathernow-fetcher` |
| S3 URL shows `403 Forbidden` | Block Public Access is still ON or Bucket Policy has wrong bucket name | Uncheck Block Public Access and verify `"Resource": "arn:aws:s3:::YOUR-BUCKET-NAME/*"` |
| Website shows old JS/CSS after editing a file | Browser cache | Hard-refresh (`Ctrl + Shift + R`) after re-uploading the file to S3 |
