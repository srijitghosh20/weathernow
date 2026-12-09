# WeatherNow AWS Management Console Deployment Guide (No IaC)

This guide walks you through deploying **WeatherNow** using only the **AWS Management Console** (no CloudFormation, no CLI, no IaC tools).

## Architecture Overview

- **Frontend Hosting:** Private Amazon S3 bucket + Amazon CloudFront (HTTPS, Free Tier friendly)
- **Backend API:** Amazon API Gateway (HTTP API, `GET /api/weather?city=...`) + AWS Lambda (`lambda_function.py`, Python 3.12, 128 MB)
- **Secrets:** `OPENWEATHER_API_KEY` stored encrypted at rest in Lambda environment variables (no extra monthly cost)
- **Custom Domain + SSL:** AWS Certificate Manager (ACM) in `us-east-1` attached to CloudFront

---

## Step 1: Get Your OpenWeatherMap API Key

1. Sign in or create a free account at [OpenWeatherMap](https://openweathermap.org/api).
2. Open **API keys** and copy your key (brand-new keys can take 10 to 30 minutes to activate).
3. Keep this key secret. Never put it in `index.html`, `config.js`, or `script.js`.

---

## Step 2: Create and Test the AWS Lambda Function

1. Open the **AWS Lambda** console in your preferred AWS Region (for example `ap-south-1` or `us-east-1`).
2. Click **Create function** -> **Author from scratch**:
   - **Function name:** `weathernow-fetcher`
   - **Runtime:** `Python 3.12` (or `Python 3.13`)
   - **Architecture:** `x86_64`
   - Click **Create function**.
3. Upload the backend code:
   - In the **Code** tab, click **Upload from** -> **.zip file**.
   - Select `lambda_function.zip` from your project folder and click **Save**.
4. Adjust timeout:
   - Go to **Configuration** -> **General configuration** -> **Edit**.
   - Set **Timeout** to `15 sec` (keep Memory at `128 MB`) and click **Save**.
5. Add environment variables:
   - Go to **Configuration** -> **Environment variables** -> **Edit** -> **Add environment variable**:
     - Key: `OPENWEATHER_API_KEY` | Value: *your OpenWeatherMap API key*
     - Key: `ALLOWED_ORIGIN` | Value: `*` *(temporarily for testing; you will change this to `https://your-custom-domain` in Step 8)*
   - Click **Save**.
6. Test Lambda directly:
   - Open the **Test** tab -> **Create new event** -> paste:
     ```json
     {
       "requestContext": { "http": { "method": "GET" } },
       "queryStringParameters": { "city": "Kolkata" }
     }
     ```
   - Click **Test** and verify `"statusCode": 200` with live Kolkata weather JSON.
7. *(Recommended Free-Tier housekeeping)*: Open **CloudWatch -> Log groups -> `/aws/lambda/weathernow-fetcher` -> Actions -> Edit retention setting** and set **14 days** so old logs do not accumulate.

---

## Step 3: Create the API Gateway HTTP API

1. Open the **Amazon API Gateway** console in the **same region** as your Lambda function.
2. Click **Create API** -> under **HTTP API**, click **Build**.
3. Under **Integrations**, click **Add integration**:
   - **Integration type:** `Lambda`
   - **Lambda function:** `weathernow-fetcher`
   - **API name:** `weathernow-api`
   - Click **Next**.
4. Under **Configure routes**:
   - **Method:** `GET`
   - **Resource path:** `/api/weather`
   - **Integration target:** `weathernow-fetcher`
   - Click **Next**.
5. Under **Configure stages**:
   - Leave Stage name as `$default` with **Auto-deploy** enabled.
   - Click **Next** -> **Create**.
6. Configure **CORS**:
   - In the left menu under **Develop**, click **CORS** -> **Configure**:
     - **Access-Control-Allow-Origin:** `*` during initial testing (replace with `https://your-custom-domain` in Step 8).
     - **Access-Control-Allow-Headers:** `content-type`, `accept`
     - **Access-Control-Allow-Methods:** `GET`, `OPTIONS`
   - Click **Save**.
7. Configure **Rate Throttling** (protects your OpenWeatherMap free-tier quota):
   - In the left menu under **Protect**, click **Throttling** -> select `$default` stage -> **Edit**.
   - Set **Rate limit** to `10` (requests/second) and **Burst limit** to `20`, then **Save**.
8. Test the API Gateway endpoint:
   - Copy the **Invoke URL** from the API overview page (e.g. `https://abc123def.execute-api.ap-south-1.amazonaws.com`).
   - Open `https://abc123def.execute-api.ap-south-1.amazonaws.com/api/weather?city=London` in your browser and confirm live JSON returns.
   - Test `...?city=NotARealCityXYZ` and confirm HTTP 404 JSON (`{"error": "City not found. Please check the spelling."}`).

---

## Step 4: Create a Private S3 Bucket and Upload Frontend Files

1. Open the **Amazon S3** console and click **Create bucket**.
2. Enter a globally unique bucket name (for example `weathernow-frontend-yourname`).
3. Keep **Block all public access** **checked** (CloudFront will read the bucket securely via Origin Access Control).
4. Click **Create bucket**.
5. Open the bucket -> click **Upload** -> **Add files** and upload only these 8 frontend files:
   - `index.html`
   - `style.css`
   - `script.js`
   - `config.js`
   - `privacy.html`
   - `terms.html`
   - `favicon.svg`
   - `favicon.ico`
   *(Do **not** upload `lambda_function.py`, `lambda_function.zip`, `lamda.py.txt`, `local_server.py`, `README.md`, `RUN_LOCALLY.md`, or `DEPLOYMENT.md` to the website bucket.)*

---

## Step 5: Request a Free SSL Certificate in `us-east-1`

> **Important:** CloudFront requires SSL certificates to be created in **US East (N. Virginia) `us-east-1`**, regardless of where your S3 bucket or Lambda lives.

1. Switch the top-right AWS region selector to **US East (N. Virginia) `us-east-1`**.
2. Open **AWS Certificate Manager (ACM)** -> click **Request** -> **Request a public certificate** -> **Next**.
3. Under **Domain names**, enter your custom domain (for example `weather.yourdomain.com`).
4. Select **DNS validation** and click **Request**.
5. Click the newly created certificate, copy the **CNAME name** and **CNAME value**, and add that CNAME record in your DNS provider (Route 53, Cloudflare, Namecheap, GoDaddy, etc.).
6. Wait until the certificate status becomes **Issued**.

---

## Step 6: Create the CloudFront Distribution and Connect Custom Domain

1. Open the **Amazon CloudFront** console and click **Create distribution**.
2. **Origin (S3 Frontend):**
   - **Origin domain:** choose your S3 bucket (`<bucket-name>.s3.<region>.amazonaws.com`).
   - **Origin access:** select **Origin access control settings (recommended)** -> click **Create new OAC** -> **Create**.
3. **Default cache behavior:**
   - **Viewer protocol policy:** `Redirect HTTP to HTTPS`
   - **Allowed HTTP methods:** `GET, HEAD`
   - **Cache policy:** `CachingOptimized`
4. **Web Application Firewall (WAF):** choose **Do not enable security protections** (avoids extra monthly WAF charges).
5. **Settings:**
   - **Price class:** `Use only North America and Europe` (lowest cost) or `Use all edge locations` if needed.
   - **Alternate domain name (CNAME):** add your custom domain (for example `weather.yourdomain.com`).
   - **Custom SSL certificate:** select your `Issued` ACM certificate from Step 5.
   - **Default root object:** `index.html`
6. Click **Create distribution**.
7. **Apply the S3 Bucket Policy (Required):**
   - In the yellow banner at the top of the new distribution, click **Copy policy**.
   - Open **S3 -> your bucket -> Permissions -> Bucket policy -> Edit**, paste the policy, and click **Save changes**.
8. **Route `/api/*` through CloudFront to API Gateway (Recommended):**
   - Open your CloudFront distribution -> **Origins** tab -> **Create origin**:
     - **Origin domain:** paste your API Gateway domain **without** `https://` (for example `abc123def.execute-api.ap-south-1.amazonaws.com`).
     - **Protocol:** `HTTPS only` (TLSv1.2).
     - Click **Create origin**.
   - Open the **Behaviors** tab -> **Create behavior**:
     - **Path pattern:** `/api/*`
     - **Origin and origin groups:** choose the API Gateway origin you just created.
     - **Viewer protocol policy:** `Redirect HTTP to HTTPS`
     - **Allowed HTTP methods:** `GET, HEAD, OPTIONS`
     - **Cache policy:** Click **Create cache policy** (`weathernow-api-cache`, Min TTL `0`, Default TTL `180`, Max TTL `300`, Query strings -> **Include specified query strings** -> `city`), then select it here. *(Or choose `CachingDisabled` if you prefer no caching.)*
     - **Origin request policy:** select **`AllViewerExceptHostHeader`** *(important so CloudFront does not overwrite API Gateway's Host header)*.
     - Click **Create behavior**.

   *(Alternative if you skip step 8: Edit `config.js` to put your full API Gateway invoke URL `https://abc123def.execute-api.<region>.amazonaws.com/api/weather` into `apiUrl`, re-upload `config.js` to S3, and run a CloudFront invalidation for `/*`.)*

---

## Step 7: Connect Your Custom Domain DNS

1. Copy the CloudFront **Distribution domain name** (for example `d1234abcd.cloudfront.net`).
2. In your DNS provider:
   - **Subdomain (e.g. `weather.yourdomain.com`):** create a **CNAME** record pointing to `d1234abcd.cloudfront.net`.
   - **Root domain (e.g. `yourdomain.com`):** use a **Route 53 A (Alias)** record pointing to the CloudFront distribution (or CNAME flattening in Cloudflare).

---

## Step 8: Lock Down CORS & Final Pre-Launch Check

1. **Lock down CORS to your custom domain:**
   - In **AWS Lambda -> `weathernow-fetcher` -> Configuration -> Environment variables**, update `ALLOWED_ORIGIN` from `*` to `https://your-custom-domain`.
   - In **API Gateway -> `weathernow-api` -> CORS**, update `Access-Control-Allow-Origin` from `*` to `https://your-custom-domain` and save.
2. **Verify everything live on `https://your-custom-domain`:**
   - Valid HTTPS padlock for your custom domain.
   - Favicon displays in the browser tab.
   - Initial weather loads for Kolkata with real conditions, hourly temperatures, 5-day forecast, and alert button.
   - Searching another city worldwide (e.g. `Tokyo`, `Paris`, `London, UK`) updates all cards, city-local time, and 48-hour alerts.
   - Invalid city search shows a clear error while keeping the last valid city on screen.
   - `°C` / `°F` toggle updates temperatures properly.
   - **Privacy Policy** (`privacy.html`) and **Terms and Conditions** (`terms.html`) load cleanly from the footer.

## Updating Frontend Files Later

Whenever you edit `index.html`, `style.css`, `script.js`, or `config.js`, upload the updated file to your S3 bucket and create a CloudFront invalidation (`CloudFront -> your distribution -> Invalidations -> Create invalidation -> /*`).
