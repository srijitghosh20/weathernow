from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

# ==========================================
# CONFIGURATION
# ==========================================

API_KEY = os.environ.get("OPENWEATHER_API_KEY", "").strip()
ALLOWED_ORIGIN = os.environ.get("ALLOWED_ORIGIN", "*").strip()

CURRENT_URL = "https://api.openweathermap.org/data/2.5/weather"
FORECAST_URL = "https://api.openweathermap.org/data/2.5/forecast"
GEO_URL = "https://api.openweathermap.org/geo/1.0/direct"
UV_URL = "https://api.open-meteo.com/v1/forecast"

CITY_PATTERN = re.compile(r"^[\w\s,.'-]{1,80}$", re.UNICODE)

# Alert thresholds aligned with IMD / standard meteorological watch/warning tiers
HEAVY_3H_MM = 15.0
ELEVATED_3H_MM = 7.5
HEAVY_24H_MM = 64.5
ELEVATED_24H_MM = 35.0
MIN_RAIN_CHANCE = 60
GUST_WATCH_KMH = 62.0
GUST_WARNING_KMH = 89.0
SEVERE_THUNDER_IDS = {202, 212, 221, 232}


def build_headers(event=None, cache_control="no-store"):
    """Build CORS and security response headers."""
    origin = ""
    if event:
        req_headers = event.get("headers") or {}
        origin = req_headers.get("origin") or req_headers.get("Origin") or ""

    if ALLOWED_ORIGIN == "*":
        allow_origin = "*"
    else:
        allowed_list = [o.strip() for o in ALLOWED_ORIGIN.split(",") if o.strip()]
        if origin and origin in allowed_list:
            allow_origin = origin
        elif allowed_list:
            allow_origin = allowed_list[0]
        else:
            allow_origin = ""

    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": cache_control,
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "GET,OPTIONS",
    }
    if allow_origin:
        headers["Access-Control-Allow-Origin"] = allow_origin
        if allow_origin != "*":
            headers["Vary"] = "Origin"
    return headers


def json_response(status_code, body, event=None, cache_control="no-store"):
    """Return an API Gateway Lambda proxy response."""
    return {
        "statusCode": status_code,
        "headers": build_headers(event, cache_control=cache_control),
        "body": "" if body is None else json.dumps(body),
    }


# ==========================================
# API REQUEST
# ==========================================

def fetch_api(url):
    """Fetch JSON from OpenWeatherMap with safe error handling."""
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "WeatherNow/1.0"}
    )

    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.loads(response.read().decode("utf-8"))

    except urllib.error.HTTPError as error:
        details = error.read().decode("utf-8", errors="replace")
        print("OpenWeatherMap HTTP error:", error.code, details[:200])

        if error.code == 404:
            raise ValueError("CITY_NOT_FOUND")
        if error.code == 401:
            raise RuntimeError("UPSTREAM_AUTH_ERROR")
        if error.code == 429:
            raise RuntimeError("RATE_LIMITED")

        raise RuntimeError("Weather API request failed")

    except urllib.error.URLError as error:
        print("Connection error:", error.reason)
        raise RuntimeError("Weather API unavailable")


def geocode_place(query):
    """Resolve smaller towns, localities, or ambiguous place names via OpenWeatherMap Geocoding."""
    params = urllib.parse.urlencode({
        "q": query,
        "limit": 1,
        "appid": API_KEY,
    })
    matches = fetch_api(f"{GEO_URL}?{params}")
    if not isinstance(matches, list) or not matches:
        raise ValueError("CITY_NOT_FOUND")
    top = matches[0]
    return {
        "lat": float(top["lat"]),
        "lon": float(top["lon"]),
        "name": top.get("name") or query,
        "state": top.get("state") or "",
        "country": top.get("country") or "",
    }



def fetch_uv_index(lat, lon):
    """Fetch live UV index from Open-Meteo by coordinates; returns None on failure."""
    if lat is None or lon is None:
        return None
    params = urllib.parse.urlencode({
        "latitude": round(float(lat), 4),
        "longitude": round(float(lon), 4),
        "current": "uv_index",
        "timezone": "auto",
    })
    request = urllib.request.Request(
        f"{UV_URL}?{params}",
        headers={"User-Agent": "WeatherNow/1.0"},
    )
    try:
        with urllib.request.urlopen(request, timeout=4) as response:
            data = json.loads(response.read().decode("utf-8"))
        uv = data.get("current", {}).get("uv_index")
        if uv is None:
            return None
        return round(float(uv), 1)
    except Exception as error:
        print("UV lookup skipped:", str(error))
        return None


# ==========================================
# WEATHER CONDITION & TIME HELPERS
# ==========================================

def get_condition(weather):
    """Map OpenWeatherMap condition IDs to WeatherNow icon/state keys."""
    weather_id = int(weather.get("id", 800))

    if 200 <= weather_id < 600:
        return "rain"
    if 600 <= weather_id < 700:
        return "cloudy"
    if 700 <= weather_id < 800:
        return "haze"
    if weather_id == 800:
        return "clear"
    if weather_id > 800:
        return "partly" if weather_id <= 802 else "cloudy"

    return "cloudy"


def get_local_time(timestamp, offset):
    """Convert Unix timestamp + timezone offset (seconds) to local datetime."""
    return datetime.fromtimestamp(timestamp + offset, tz=timezone.utc)


def format_hour_label(hour):
    """Format 0-23 hour as 12-hour label such as '2 PM'."""
    suffix = "AM" if hour < 12 else "PM"
    display_hour = hour % 12 or 12
    return f"{display_hour} {suffix}"


def format_time_range(start_dt, end_dt):
    """Format a local datetime range cleanly."""
    start_day = start_dt.strftime("%a %d %b")
    end_day = end_dt.strftime("%a %d %b")
    if start_day == end_day:
        return f"{start_day}, {format_hour_label(start_dt.hour)} to {format_hour_label(end_dt.hour)}"
    return f"{start_day}, {format_hour_label(start_dt.hour)} to {end_day}, {format_hour_label(end_dt.hour)}"


def is_night_hour(local_dt, sunrise_minutes, sunset_minutes):
    """Determine if a local hour falls outside daylight."""
    if sunrise_minutes is not None and sunset_minutes is not None and sunset_minutes > sunrise_minutes:
        minutes = local_dt.hour * 60 + local_dt.minute
        return minutes < sunrise_minutes or minutes >= sunset_minutes
    return local_dt.hour < 6 or local_dt.hour >= 18


# ==========================================
# WEATHER ALERTS FROM 48H FORECAST
# ==========================================

def build_alerts(forecast_items, current_timestamp, timezone_offset):
    """Analyze the next 48 hours of OpenWeatherMap forecast slots for severe weather."""
    window = [
        item for item in forecast_items
        if current_timestamp - 1800 <= int(item.get("dt", 0)) <= current_timestamp + 48 * 3600
    ]
    if not window:
        return {"level": "clear", "items": []}

    items = []

    rain_mm = [float(slot.get("rain", {}).get("3h", 0.0) or 0.0) for slot in window]
    pops = [round(float(slot.get("pop", 0.0) or 0.0) * 100) for slot in window]

    peak_idx = max(range(len(window)), key=lambda idx: rain_mm[idx])
    peak_3h = rain_mm[peak_idx]

    max_24h = 0.0
    max_24h_start = 0
    for idx in range(len(window)):
        total_8 = sum(rain_mm[idx: idx + 8])
        if total_8 > max_24h:
            max_24h = total_8
            max_24h_start = idx

    rainy_indices = [idx for idx, val in enumerate(rain_mm) if val >= ELEVATED_3H_MM]
    relevant_pops = [pops[idx] for idx, val in enumerate(rain_mm) if val >= 2.0]
    max_chance = max(relevant_pops) if relevant_pops else (max(pops) if pops else 0)

    heavy_amount = peak_3h >= HEAVY_3H_MM or max_24h >= HEAVY_24H_MM
    elevated_amount = peak_3h >= ELEVATED_3H_MM or max_24h >= ELEVATED_24H_MM
    likely = max_chance >= MIN_RAIN_CHANCE

    if heavy_amount or (elevated_amount and likely):
        level = "warning" if (heavy_amount and likely) else "watch"
        start_idx = rainy_indices[0] if rainy_indices else max_24h_start
        end_idx = rainy_indices[-1] if rainy_indices else min(len(window) - 1, max_24h_start + 7)
        start_dt = get_local_time(int(window[start_idx]["dt"]), timezone_offset)
        end_dt = get_local_time(int(window[end_idx]["dt"]) + 3 * 3600, timezone_offset)
        peak_dt = get_local_time(int(window[peak_idx]["dt"]), timezone_offset)

        items.append({
            "kind": "Heavy rain",
            "level": level,
            "headline": f"Heavy rain {'expected' if level == 'warning' else 'possible'}: {format_time_range(start_dt, end_dt)}",
            "detail": (
                f"Up to {peak_3h:.1f} mm in 3 hours (peaks {format_time_range(peak_dt, peak_dt + timedelta(hours=3))}), "
                f"{round(max_24h)} mm in 24 hours, rain chance up to {max_chance}%."
            ),
        })

    storm_indices = [
        idx for idx, slot in enumerate(window)
        if 200 <= int(slot.get("weather", [{}])[0].get("id", 800)) < 300
    ]
    if storm_indices:
        severe = any(
            int(window[idx].get("weather", [{}])[0].get("id", 800)) in SEVERE_THUNDER_IDS
            for idx in storm_indices
        )
        level = "warning" if severe else "watch"
        start_dt = get_local_time(int(window[storm_indices[0]]["dt"]), timezone_offset)
        end_dt = get_local_time(int(window[storm_indices[-1]]["dt"]) + 3 * 3600, timezone_offset)
        items.append({
            "kind": "Thunderstorm",
            "level": level,
            "headline": f"Thunderstorms {'expected' if severe else 'possible'}: {format_time_range(start_dt, end_dt)}",
            "detail": (
                "Forecast indicates heavy thunderstorms. Expect lightning and sudden downpours."
                if severe
                else "Expect lightning and sudden downpours."
            ),
        })

    gusts_kmh = [
        float(slot.get("wind", {}).get("gust") or slot.get("wind", {}).get("speed") or 0.0) * 3.6
        for slot in window
    ]
    gust_idx = max(range(len(window)), key=lambda idx: gusts_kmh[idx])
    peak_gust = gusts_kmh[gust_idx]
    if peak_gust >= GUST_WATCH_KMH:
        level = "warning" if peak_gust >= GUST_WARNING_KMH else "watch"
        gust_dt = get_local_time(int(window[gust_idx]["dt"]), timezone_offset)
        items.append({
            "kind": "Strong wind",
            "level": level,
            "headline": f"Strong winds {'expected' if level == 'warning' else 'possible'}: {format_time_range(gust_dt, gust_dt + timedelta(hours=3))}",
            "detail": f"Gusts up to {round(peak_gust)} km/h.",
        })

    if any(item["level"] == "warning" for item in items):
        overall = "warning"
    elif items:
        overall = "watch"
    else:
        overall = "clear"

    return {"level": overall, "items": items}


# ==========================================
# MAIN WEATHER FUNCTION
# ==========================================

def interpolate_temp(forecast_items, target_timestamp):
    """Linearly interpolate temperature between surrounding 3-hour forecast points."""
    before = None
    after = None
    for item in forecast_items:
        dt = int(item["dt"])
        if dt <= target_timestamp:
            before = item
        elif after is None:
            after = item
            break

    if before and after and int(after["dt"]) > int(before["dt"]):
        ratio = (target_timestamp - int(before["dt"])) / (int(after["dt"]) - int(before["dt"]))
        t0 = float(before["main"]["temp"])
        t1 = float(after["main"]["temp"])
        return t0 + (t1 - t0) * ratio, before

    nearest = min(forecast_items, key=lambda item: abs(int(item["dt"]) - target_timestamp))
    return float(nearest["main"]["temp"]), nearest


def fetch_weather_pair(query_dict):
    """Fetch current weather and 5-day forecast concurrently."""
    params = urllib.parse.urlencode({**query_dict, "appid": API_KEY, "units": "metric"})
    with ThreadPoolExecutor(max_workers=2) as pool:
        current_future = pool.submit(fetch_api, f"{CURRENT_URL}?{params}")
        forecast_future = pool.submit(fetch_api, f"{FORECAST_URL}?{params}")
        return current_future.result(), forecast_future.result()


def get_weather(city=None, lat=None, lon=None):
    """Fetch current conditions and 5-day forecast by city/place name or coordinates."""
    geo_meta = None

    uv_value = None

    if lat is not None and lon is not None:
        with ThreadPoolExecutor(max_workers=3) as pool:
            uv_future = pool.submit(fetch_uv_index, lat, lon)
            current_data, forecast_data = fetch_weather_pair({"lat": lat, "lon": lon})
            uv_value = uv_future.result()
    else:
        try:
            current_data, forecast_data = fetch_weather_pair({"q": city})
        except ValueError as err:
            if str(err) != "CITY_NOT_FOUND":
                raise
            # Fallback to OpenWeatherMap Geocoding so smaller towns and localities resolve cleanly
            geo_meta = geocode_place(city)
            with ThreadPoolExecutor(max_workers=3) as pool:
                uv_future = pool.submit(fetch_uv_index, geo_meta["lat"], geo_meta["lon"])
                current_data, forecast_data = fetch_weather_pair({
                    "lat": geo_meta["lat"],
                    "lon": geo_meta["lon"],
                })
                uv_value = uv_future.result()

    current = current_data["main"]
    wind = current_data.get("wind", {})
    weather = current_data["weather"][0]
    system = current_data.get("sys", {})
    coord = current_data.get("coord", {})

    if uv_value is None and coord.get("lat") is not None and coord.get("lon") is not None:
        uv_value = fetch_uv_index(coord["lat"], coord["lon"])

    city_name = (geo_meta["name"] if geo_meta else None) or current_data.get("name") or city or "Selected location"
    country_code = (geo_meta["country"] if geo_meta else None) or system.get("country", "")
    state_name = geo_meta["state"] if geo_meta else ""
    country_label = f"{state_name}, {country_code}".strip(", ") if state_name else country_code

    timezone_offset = int(current_data.get("timezone", 0))
    current_timestamp = int(current_data["dt"])
    local_now = get_local_time(current_timestamp, timezone_offset)

    sunrise = None
    sunset = None
    sunrise_minutes = None
    sunset_minutes = None
    if "sunrise" in system and "sunset" in system:
        sunrise_dt = get_local_time(int(system["sunrise"]), timezone_offset)
        sunset_dt = get_local_time(int(system["sunset"]), timezone_offset)
        sunrise = sunrise_dt.strftime("%H:%M")
        sunset = sunset_dt.strftime("%H:%M")
        sunrise_minutes = sunrise_dt.hour * 60 + sunrise_dt.minute
        sunset_minutes = sunset_dt.hour * 60 + sunset_dt.minute

    current_weather = {
        "temp": round(current["temp"]),
        "feelsLike": round(current["feels_like"]),
        "condition": get_condition(weather),
        "description": str(weather.get("description", "")).capitalize(),
        "humidity": int(current["humidity"]),
        "windKmh": round(float(wind.get("speed", 0)) * 3.6),
        "windDeg": int(wind.get("deg", 0)),
        "visibilityKm": round(float(current_data["visibility"]) / 1000, 1) if "visibility" in current_data else None,
        "pressureHpa": int(current["pressure"]),
        "uv": uv_value,
    }

    forecast_items = forecast_data.get("list", [])
    if not forecast_items:
        raise RuntimeError("Forecast data unavailable")

    grouped_forecast = defaultdict(list)
    for item in forecast_items:
        local_date = get_local_time(int(item["dt"]), timezone_offset).date()
        grouped_forecast[local_date].append(item)

    today = local_now.date()
    days = []

    for day_index in range(5):
        target_date = today + timedelta(days=day_index)
        entries = grouped_forecast.get(target_date, [])
        if not entries and day_index == 0:
            entries = forecast_items[:4]
        if not entries:
            continue

        temperatures = [float(item["main"]["temp"]) for item in entries]
        if day_index == 0:
            temperatures.append(float(current["temp"]))

        conditions = [get_condition(item["weather"][0]) for item in entries]
        rain_chances = [float(item.get("pop", 0)) * 100 for item in entries]

        main_condition = Counter(conditions).most_common(1)[0][0]
        high = round(max(temperatures))
        low = round(min(temperatures))
        rain = round(max(rain_chances))

        days.append([main_condition, high, low, rain])

    hourly = []
    for hour_index in range(25):
        target_timestamp = current_timestamp + hour_index * 3600
        local_dt = get_local_time(target_timestamp, timezone_offset)

        if hour_index == 0:
            temperature = float(current["temp"])
            condition = get_condition(weather)
        else:
            temperature, nearest = interpolate_temp(forecast_items, target_timestamp)
            condition = get_condition(nearest["weather"][0])

        hourly.append({
            "hour": local_dt.hour,
            "isNow": hour_index == 0,
            "temp": round(temperature, 1),
            "condition": condition,
            "isNight": is_night_hour(local_dt, sunrise_minutes, sunset_minutes),
        })

    alerts = build_alerts(forecast_items, current_timestamp, timezone_offset)

    return {
        "city": city_name,
        "country": country_label,
        "coord": {
            "lat": coord.get("lat"),
            "lon": coord.get("lon"),
        },
        "timezoneOffset": timezone_offset,
        "observedHour": local_now.hour,
        "observedMinute": local_now.minute,
        "localDate": local_now.strftime("%Y-%m-%d"),
        "observedAt": local_now.strftime("%Y-%m-%d %H:%M"),
        "current": current_weather,
        "sunrise": sunrise,
        "sunset": sunset,
        "days": days,
        "hourly": hourly,
        "alerts": alerts,
        "dataSource": "OpenWeatherMap",
    }


# ==========================================
# AWS LAMBDA HANDLER
# ==========================================

def lambda_handler(event, context):
    """Handle API Gateway HTTP API (v2) and REST API (v1) weather requests."""
    event = event or {}
    method = (
        event.get("requestContext", {})
        .get("http", {})
        .get("method")
        or event.get("httpMethod", "GET")
    ).upper()

    if method == "OPTIONS":
        return json_response(200, None, event=event)

    if method != "GET":
        return json_response(405, {"error": "Method not allowed."}, event=event)

    if not API_KEY:
        return json_response(500, {"error": "Weather API key is not configured."}, event=event)

    query_params = event.get("queryStringParameters") or {}
    city = (query_params.get("city") or "").strip()
    lat_raw = query_params.get("lat")
    lon_raw = query_params.get("lon")

    lat = None
    lon = None
    if lat_raw is not None and lon_raw is not None:
        try:
            lat = float(lat_raw)
            lon = float(lon_raw)
        except (TypeError, ValueError):
            return json_response(400, {"error": "Invalid coordinates."}, event=event)
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            return json_response(400, {"error": "Coordinates out of range."}, event=event)
    else:
        if not city:
            return json_response(400, {"error": "Please enter a city or place name."}, event=event)
        if not CITY_PATTERN.match(city):
            return json_response(400, {"error": "Please enter a valid city or place name."}, event=event)

    try:
        result = get_weather(city=city, lat=lat, lon=lon)
        return json_response(200, result, event=event, cache_control="public, max-age=180")

    except ValueError as error:
        if str(error) == "CITY_NOT_FOUND":
            return json_response(404, {"error": "Place not found. Check the spelling or include a country code."}, event=event)
        return json_response(400, {"error": "Invalid weather request."}, event=event)

    except Exception as error:
        print("WeatherNow error:", str(error))
        return json_response(502, {"error": "Weather service is temporarily unavailable."}, event=event)
