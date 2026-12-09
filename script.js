/**
 * WeatherNow: front-end logic (vanilla JavaScript, no dependencies).
 *
 * Sections
 *   1. Configuration & client cache
 *   2. WeatherService (AWS API Gateway + Lambda)
 *   3. Formatting & safety helpers
 *   4. Renderers
 *   5. UI controllers (search, geolocation, units, navigation, hourly scrolling)
 *   6. Start-up
 */
(() => {
  'use strict';

  /* ================================================================
     1. CONFIGURATION & CLIENT CACHE
     Default endpoint '/api/weather' routes through CloudFront to
     Amazon API Gateway on the same origin. Override with
     window.WEATHERNOW_CONFIG = { apiUrl: 'https://...' } if needed.
     ================================================================ */
  const API_ENDPOINT = (window.WEATHERNOW_CONFIG && window.WEATHERNOW_CONFIG.apiUrl) || '/api/weather';
  const REQUEST_TIMEOUT_MS = 12000;
  const CACHE_TTL_MS = 3 * 60 * 1000;
  const MAX_RECENT = 5;
  const STORAGE_UNIT = 'weathernow-unit';
  const STORAGE_LAST = 'weathernow-last-city';
  const STORAGE_RECENT = 'weathernow-recent';

  const CONDITIONS = {
    clear: 'Sunny',
    partly: 'Partly Cloudy',
    cloudy: 'Cloudy',
    haze: 'Hazy Sunshine',
    rain: 'Light Rain',
  };

  /* ================================================================
     2. WEATHER SERVICE
     ================================================================ */
  const weatherCache = new Map();

  async function requestWeather(queryString, cacheKey) {
    const now = Date.now();
    const cached = cacheKey ? weatherCache.get(cacheKey) : null;
    if (cached && now - cached.at < CACHE_TTL_MS) {
      return cached.data;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${API_ENDPOINT}?${queryString}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (response.status === 404) {
        throw new Error('CITY_NOT_FOUND');
      }
      if (response.status === 400) {
        const err = new Error('INVALID_CITY');
        err.detail = payload && payload.error ? String(payload.error) : 'Please enter a valid city or place name.';
        throw err;
      }
      if (!response.ok) {
        throw new Error(`HTTP_${response.status}`);
      }
      if (!payload || !payload.current || !Array.isArray(payload.days) || !Array.isArray(payload.hourly)) {
        throw new Error('INVALID_RESPONSE');
      }

      if (cacheKey) {
        weatherCache.set(cacheKey, { at: Date.now(), data: payload });
      }
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  const WeatherService = {
    getWeather(query) {
      const trimmed = query.trim();
      return requestWeather(`city=${encodeURIComponent(trimmed)}`, `q:${trimmed.toLowerCase()}`);
    },
    getWeatherByCoords(lat, lon) {
      const la = Number(lat).toFixed(4);
      const lo = Number(lon).toFixed(4);
      return requestWeather(`lat=${encodeURIComponent(la)}&lon=${encodeURIComponent(lo)}`, `c:${la},${lo}`);
    },
  };

  /* ================================================================
     3. FORMATTING & SAFETY HELPERS
     ================================================================ */
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => document.querySelectorAll(selector);
  const setText = (selector, value) => { $(selector).textContent = value; };
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));

  const safeCondition = (condition) => (Object.hasOwn(CONDITIONS, condition) ? condition : 'cloudy');

  function readStorage(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function saveStorage(key, value) {
    try { localStorage.setItem(key, value); } catch { /* storage can be blocked */ }
  }
  function readRecentCities() {
    try {
      const parsed = JSON.parse(readStorage(STORAGE_RECENT) || '[]');
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()).slice(0, MAX_RECENT) : [];
    } catch {
      return [];
    }
  }

  const state = {
    unit: readStorage(STORAGE_UNIT) === 'F' ? 'F' : 'C',
    weather: null,
    recent: readRecentCities(),
    requestId: 0,
  };

  const convert = (celsius) => Math.round(state.unit === 'F' ? celsius * 9 / 5 + 32 : celsius);
  const degrees = (celsius) => `${convert(celsius)}°`;
  const fullTemp = (celsius) => `${convert(celsius)}°${state.unit}`;

  function toMinutes(clock) {
    const [h, m] = clock.split(':').map(Number);
    return h * 60 + m;
  }
  function to12Hour(clock) {
    const [h, m] = clock.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }
  const hourLabel = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;

  const iconId = (condition, isNight = false) => {
    const key = safeCondition(condition);
    if (isNight && key === 'clear') return '#w-clear-night';
    if (isNight && key === 'partly') return '#w-partly-night';
    return `#w-${key}`;
  };
  const conditionLabel = (condition, isNight = false) => {
    const key = safeCondition(condition);
    if (isNight && key === 'clear') return 'Clear';
    if (isNight && key === 'haze') return 'Hazy';
    return CONDITIONS[key];
  };

  const compassPoint = (deg) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(deg / 45) % 8];

  function uvInfo(uv) {
    if (uv <= 2) return { level: 'Low', advice: 'No special protection needed' };
    if (uv <= 5) return { level: 'Moderate', advice: 'Wear sunscreen at midday' };
    if (uv <= 7) return { level: 'High', advice: 'Seek shade at midday' };
    return { level: 'Very high', advice: 'Limit time in the sun' };
  }

  function getObservedClock(w) {
    if (Number.isInteger(w.observedHour) && Number.isInteger(w.observedMinute)) {
      return { hour: w.observedHour, minute: w.observedMinute };
    }
    if (typeof w.observedAt === 'string' && w.observedAt.includes(' ')) {
      const timePart = w.observedAt.split(' ')[1];
      const [h, m] = timePart.split(':').map(Number);
      if (!Number.isNaN(h) && !Number.isNaN(m)) return { hour: h, minute: m };
    }
    return { hour: 12, minute: 0 };
  }

  /* ================================================================
     4. RENDERERS
     ================================================================ */
  function renderCurrent(w) {
    const c = w.current;
    const isNightNow = Boolean(w.hourly[0] && w.hourly[0].isNight);
    const condKey = safeCondition(c.condition);
    const obs = getObservedClock(w);
    const obsClock = `${String(obs.hour).padStart(2, '0')}:${String(obs.minute).padStart(2, '0')}`;

    setText('#city-name', w.city);
    setText('#country-name', w.country || '');
    setText('#temperature', convert(c.temp));
    setText('#temperature-unit', `°${state.unit}`);
    setText('#condition', conditionLabel(condKey, isNightNow));
    setText('#snapshot-time', `Observed at ${to12Hour(obsClock)} local time`);
    setText('#feels-like', fullTemp(c.feelsLike));
    setText('#temp-high', w.days[0] ? fullTemp(w.days[0][1]) : '--');
    setText('#temp-low', w.days[0] ? fullTemp(w.days[0][2]) : '--');
    $('#main-icon').setAttribute('href', iconId(condKey, isNightNow));
    $('#main-card').dataset.sky = condKey;
    $$('[data-city-label]').forEach((el) => { el.textContent = w.city; });
  }

  function renderMetrics(w) {
    const c = w.current;
    const obs = getObservedClock(w);
    const obsMinutes = obs.hour * 60 + obs.minute;

    setText('#humidity', c.humidity);
    $('#humidity-bar').style.width = `${clamp(c.humidity, 0, 100)}%`;
    setText('#humidity-note', c.humidity >= 70 ? 'The air feels damp' : c.humidity >= 40 ? 'Moderately humid' : 'The air is dry');

    setText('#wind', c.windKmh);
    $('#wind-arrow').style.transform = `rotate(${c.windDeg + 180}deg)`;
    setText('#wind-note', `From the ${compassPoint(c.windDeg)}`);

    if (c.visibilityKm === null || c.visibilityKm === undefined) {
      setText('#visibility', '--');
      $('#visibility-bar').style.width = '0%';
      setText('#visibility-note', 'Visibility not provided by current feed');
    } else {
      setText('#visibility', c.visibilityKm);
      $('#visibility-bar').style.width = `${clamp(c.visibilityKm / 20 * 100, 4, 100)}%`;
      setText('#visibility-note', c.visibilityKm >= 10 ? 'Clear view' : c.visibilityKm >= 5 ? 'Slightly reduced' : 'Reduced visibility');
    }

    setText('#pressure', c.pressureHpa);
    const share = clamp((c.pressureHpa - 980) / 60 * 100, 0, 100);
    $('#pressure-arc').style.strokeDasharray = `${share} 100`;
    setText('#pressure-note', c.pressureHpa < 1009 ? 'Below average' : c.pressureHpa > 1017 ? 'Above average' : 'Near average');

    const uvMarker = $('#uv-marker');
    if (c.uv === null || c.uv === undefined || Number.isNaN(Number(c.uv))) {
      setText('#uv', '--');
      setText('#uv-level', 'Unavailable');
      setText('#uv-note', 'UV index is temporarily unavailable');
      uvMarker.hidden = true;
    } else {
      const uvVal = Math.max(0, Number(c.uv));
      const uv = uvInfo(uvVal);
      setText('#uv', uvVal.toFixed(1).replace(/\.0$/, ''));
      setText('#uv-level', uv.level);
      setText('#uv-note', uv.advice);
      uvMarker.hidden = false;
      uvMarker.style.left = `${clamp(uvVal / 11 * 100, 0, 100)}%`;
    }

    if (w.sunrise && w.sunset) {
      setText('#sunrise', to12Hour(w.sunrise));
      setText('#sunset', to12Hour(w.sunset));
      const rise = toMinutes(w.sunrise);
      const set = toMinutes(w.sunset);
      const span = set - rise;
      const t = span > 0 ? clamp((obsMinutes - rise) / span, 0, 1) : 0;
      const point = (p0, p1, p2) => (1 - t) ** 2 * p0 + 2 * (1 - t) * t * p1 + t ** 2 * p2;
      $('#sun-dot').setAttribute('cx', point(14, 80, 146).toFixed(1));
      $('#sun-dot').setAttribute('cy', point(72, -34, 72).toFixed(1));
    } else {
      setText('#sunrise', '--');
      setText('#sunset', '--');
      $('#sun-dot').setAttribute('cx', '14');
      $('#sun-dot').setAttribute('cy', '72');
    }
  }

  function renderHourly(w) {
    $('#hourly-list').innerHTML = w.hourly.map((h) => {
      const cond = safeCondition(h.condition);
      const isNight = Boolean(h.isNight);
      const label = escapeHtml(conditionLabel(cond, isNight));
      const timeText = h.isNow ? 'Now' : escapeHtml(hourLabel(Number(h.hour) || 0));
      return `
      <li class="hour${h.isNow ? ' is-now' : ''}">
        <span class="hour-time">${timeText}</span>
        <svg role="img" aria-label="${label}"><use href="${iconId(cond, isNight)}"/></svg>
        <span class="hour-temp">${escapeHtml(degrees(Number(h.temp) || 0))}</span>
      </li>`;
    }).join('');
  }

  function renderDaily(w) {
    if (!w.days.length) {
      $('#daily-list').innerHTML = '';
      return;
    }
    const weekMax = Math.max(...w.days.map((d) => Number(d[1])));
    const weekMin = Math.min(...w.days.map((d) => Number(d[2])));
    const span = weekMax - weekMin || 1;

    let baseDate = new Date();
    if (typeof w.localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(w.localDate)) {
      const [yr, mo, dy] = w.localDate.split('-').map(Number);
      baseDate = new Date(yr, mo - 1, dy);
    }

    $('#daily-list').innerHTML = w.days.map(([condition, high, low], i) => {
      const cond = safeCondition(condition);
      const date = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + i);
      const name = i === 0 ? 'Today' : escapeHtml(date.toLocaleDateString('en-GB', { weekday: 'long' }));
      const dateLabel = escapeHtml(date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
      const left = clamp((low - weekMin) / span * 100, 0, 100);
      const width = clamp((high - low) / span * 100, 2, 100 - left);
      return `
      <li class="panel day${i === 0 ? ' is-today' : ''}">
        <div class="day-name">${name}<span>${dateLabel}</span></div>
        <svg class="day-icon" aria-hidden="true"><use href="${iconId(cond)}"/></svg>
        <p class="day-condition">${escapeHtml(CONDITIONS[cond])}</p>
        <p class="day-temps"><span><span class="sr-only">High </span>${escapeHtml(degrees(high))}</span><span class="low"><span class="sr-only">Low </span>${escapeHtml(degrees(low))}</span></p>
        <div class="range" aria-hidden="true"><span style="left:${left}%;width:${width}%"></span></div>
      </li>`;
    }).join('');
  }

  function renderHighlights(w) {
    const c = w.current;
    const obs = getObservedClock(w);
    const todayStats = w.days[0] || ['cloudy', c.temp, c.temp, 0];
    const [, high, low, rain] = todayStats;

    const daylight = w.hourly.filter((h) => !h.isNow && !h.isNight && h.condition !== 'rain');
    const best = daylight.sort((a, b) => Math.abs(a.temp - 23) - Math.abs(b.temp - 23))[0];
    const feelGap = c.feelsLike - c.temp;
    const bestIndex = best ? w.hourly.indexOf(best) : -1;

    const items = [
      {
        icon: 'i-umbrella',
        title: 'Chance of rain today',
        value: `${Math.round(rain)}%`,
        text: rain >= 60 ? 'Take an umbrella with you.' : rain >= 25 ? 'A compact umbrella is worth packing.' : 'You can likely leave the umbrella at home.',
      },
      {
        icon: 'i-thermo',
        title: 'High to low today',
        value: `${degrees(high)} to ${degrees(low)}`,
        text: high - low >= 9 ? 'A wide swing. Layers will help.' : 'Fairly steady through the day.',
      },
      {
        icon: 'i-drop',
        title: 'Comfort now',
        value: `Feels ${fullTemp(c.feelsLike)}`,
        text: feelGap > 0 ? 'Humidity makes it feel warmer than it is.' : feelGap < 0 ? 'Wind makes it feel colder than it is.' : 'It feels like the measured temperature.',
      },
      {
        icon: 'i-walk',
        title: 'Best time outdoors',
        value: best ? `${hourLabel(best.hour)} ${bestIndex >= 24 - obs.hour ? 'tomorrow' : 'today'}` : 'Stay flexible',
        text: best ? `Dry, in daylight and ${fullTemp(best.temp)}.` : 'No dry daylight hour in the next 24 hours.',
      },
    ];

    $('#highlights-list').innerHTML = items.map((item) => `
      <article class="highlight">
        <svg aria-hidden="true"><use href="#${escapeHtml(item.icon)}"/></svg>
        <h3>${escapeHtml(item.title)}</h3>
        <p class="highlight-value">${escapeHtml(item.value)}</p>
        <p class="highlight-text">${escapeHtml(item.text)}</p>
      </article>`).join('');
  }

  function renderRecentCities() {
    const box = $('#recent-cities');
    box.innerHTML = state.recent.map((city) => (
      `<button type="button" class="chip" data-city="${escapeHtml(city)}" aria-pressed="${String(Boolean(state.weather && state.weather.city === city))}">${escapeHtml(city)}</button>`
    )).join('');
  }

  /** Redraws everything from state. Used for new searches and unit changes. */
  function render() {
    const w = state.weather;
    if (!w) return;
    $('#empty-prompt').hidden = true;
    $('#dashboard').hidden = false;
    $('#forecast').hidden = false;
    renderCurrent(w);
    renderMetrics(w);
    renderHourly(w);
    renderDaily(w);
    renderHighlights(w);
    renderWeatherAlert(w);
    renderRecentCities();
    requestAnimationFrame(updateArrows);
  }

  /* ================================================================
     WEATHER ALERTS (derived server-side from 48h OpenWeatherMap forecast)
     ================================================================ */
  const ALERT_SCOPE = 'Checks heavy rain, thunderstorms and strong wind gusts only. Earthquake, cyclone, flood and tsunami warnings require official government feeds.';

  function showAlertPopup({ level, title, city, lines = [], note, retry = false, kinds = '' }) {
    const popup = $('#weather-alert');
    popup.dataset.level = level;
    popup.setAttribute('role', level === 'warning' || level === 'watch' ? 'alert' : 'status');
    $('#wx-alert-icon').setAttribute('href', level === 'clear' ? '#i-eye' : '#i-alert');
    setText('#wx-alert-title', title);
    setText('#wx-alert-city', city);
    setText('#wx-alert-note', note);
    $('#wx-alert-retry').hidden = !retry;
    const list = $('#wx-alert-list');
    list.replaceChildren(...lines.map(({ headline, detail }) => {
      const item = document.createElement('li');
      const strong = document.createElement('strong');
      strong.textContent = headline;
      item.append(strong);
      if (detail) {
        const span = document.createElement('span');
        span.textContent = detail;
        item.append(span);
      }
      return item;
    }));
    popup.hidden = true;

    const button = $('#wx-alert-button');
    const labels = {
      warning: kinds ? `Red alert: ${kinds}` : 'Red alert',
      watch: kinds ? `Alert: ${kinds}` : 'Alert',
      clear: 'No alert',
      unavailable: 'Alerts unavailable',
    };
    button.dataset.level = level;
    setText('#wx-alert-button-label', labels[level]);
    $('#wx-alert-button-icon').setAttribute('href', level === 'clear' ? '#i-eye' : '#i-alert');
    button.setAttribute('aria-expanded', 'false');
    button.hidden = false;
  }

  const hideAlertPopup = () => {
    $('#weather-alert').hidden = true;
    $('#wx-alert-button').setAttribute('aria-expanded', 'false');
  };

  function showAlertUnavailable(city) {
    showAlertPopup({
      level: 'unavailable',
      title: 'Live weather alerts unavailable',
      city,
      lines: [{ headline: `Live forecast alerts for ${city} could not be loaded.`, detail: 'Check your connection and try again.' }],
      note: ALERT_SCOPE,
      retry: true,
    });
  }

  function renderWeatherAlert(w) {
    hideAlertPopup();
    const alerts = w && w.alerts;
    if (!alerts || !Array.isArray(alerts.items)) {
      showAlertUnavailable(w.city);
      return;
    }

    const obs = getObservedClock(w);
    const obsClock = `${String(obs.hour).padStart(2, '0')}:${String(obs.minute).padStart(2, '0')}`;
    const note = `48-hour outlook from OpenWeatherMap via AWS Lambda, updated ${to12Hour(obsClock)} ${w.city} time. This is a forecast summary, not an official warning. ${ALERT_SCOPE}`;

    if (alerts.level === 'clear' || !alerts.items.length) {
      showAlertPopup({
        level: 'clear',
        title: 'No severe weather alert',
        city: `${w.city}, next 48 hours`,
        lines: [{ headline: 'No heavy rain, thunderstorm or strong wind gust alert is flagged.', detail: 'Light or moderate showers may still occur.' }],
        note,
      });
      return;
    }

    const names = alerts.items.map((item) => item.kind).join(' and ');
    showAlertPopup({
      level: alerts.level === 'warning' ? 'warning' : 'watch',
      title: `${names} ${alerts.level === 'warning' ? 'warning' : 'watch'}`,
      city: `${w.city}, next 48 hours`,
      lines: alerts.items,
      note,
      kinds: names,
    });
  }

  function initWeatherAlert() {
    $('#wx-alert-button').addEventListener('click', () => {
      const popup = $('#weather-alert');
      popup.hidden = !popup.hidden;
      $('#wx-alert-button').setAttribute('aria-expanded', String(!popup.hidden));
    });
    $('#wx-alert-close').addEventListener('click', () => { hideAlertPopup(); $('#wx-alert-button').focus(); });
    $('#wx-alert-retry').addEventListener('click', () => {
      if (state.weather) search(state.weather.city, { scroll: false });
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#weather-alert').hidden) hideAlertPopup(); });
  }

  /* ================================================================
     5. UI CONTROLLERS
     ================================================================ */
  const input = $('#city-input');

  function showError(title, message) {
    setText('#error-title', title);
    setText('#error-text', message);
    $('#search-error').hidden = false;
    input.setAttribute('aria-invalid', 'true');
  }
  function clearError() {
    $('#search-error').hidden = true;
    input.removeAttribute('aria-invalid');
  }
  function setLoading(loading) {
    $('#search-form').classList.toggle('is-loading', loading);
    $('#dashboard-grid').classList.toggle('is-loading', loading);
    $('#forecast').classList.toggle('is-loading', loading);
    $('#dashboard-grid').setAttribute('aria-busy', String(loading));
    setText('#search-label', loading ? 'Searching' : 'Search');
  }

  function rememberCity(cityName) {
    if (!cityName) return;
    saveStorage(STORAGE_LAST, cityName);
    state.recent = [cityName, ...state.recent.filter((c) => c.toLowerCase() !== cityName.toLowerCase())].slice(0, MAX_RECENT);
    saveStorage(STORAGE_RECENT, JSON.stringify(state.recent));
  }

  async function loadWeather(fetcher, label, { scroll = true } = {}) {
    clearError();
    const requestId = ++state.requestId;
    if (state.weather) setLoading(true);
    else {
      $('#search-form').classList.add('is-loading');
      setText('#search-label', 'Searching');
    }

    try {
      const weather = await fetcher();
      if (requestId !== state.requestId) return;
      state.weather = weather;
      rememberCity(weather.city);
      render();
      $('#hourly-list').scrollLeft = 0;
      updateArrows();
      replayEntrance();
      input.value = '';
      setText('#live-status', `Showing live weather for ${weather.city}${weather.country ? `, ${weather.country}` : ''}.`);
      if (scroll) {
        input.blur();
        $('#dashboard').scrollIntoView({ block: 'start' });
      }
    } catch (error) {
      if (requestId !== state.requestId) return;
      const fallbackNote = state.weather ? ` Still showing ${state.weather.city}.` : '';
      if (error.message === 'CITY_NOT_FOUND') {
        showError(`Place not found: "${label}"`, `Check the spelling, or add a country code such as "${label}, IN" or "${label}, US".${fallbackNote}`);
      } else if (error.message === 'INVALID_CITY') {
        showError('Invalid place name', `${error.detail}${fallbackNote}`);
      } else {
        showError('Weather could not be loaded', `Check your connection or API deployment, then try again.${fallbackNote}`);
      }
    } finally {
      if (requestId === state.requestId) setLoading(false);
    }
  }

  function search(query, { scroll = true } = {}) {
    const term = query.trim();
    if (!term) {
      setLoading(false);
      showError('Enter a city or place name', 'Type any city, town, or locality worldwide, or click Use my location.');
      input.focus();
      return;
    }
    loadWeather(() => WeatherService.getWeather(term), term, { scroll });
  }

  function useMyLocation() {
    if (!navigator.geolocation) {
      showError('Location unavailable', 'Your browser does not support geolocation. Search any city or town above.');
      return;
    }
    const locateBtn = $('#locate-button');
    locateBtn.disabled = true;
    locateBtn.querySelector('span').textContent = 'Locating...';

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        locateBtn.disabled = false;
        locateBtn.querySelector('span').textContent = 'Use my location';
        loadWeather(
          () => WeatherService.getWeatherByCoords(pos.coords.latitude, pos.coords.longitude),
          'your location',
          { scroll: true }
        );
      },
      () => {
        locateBtn.disabled = false;
        locateBtn.querySelector('span').textContent = 'Use my location';
        showError('Location permission denied', 'Allow location access or type any city, town, or place name above.');
      },
      { timeout: 10000, maximumAge: 300000 }
    );
  }

  function replayEntrance() {
    const grid = $('#dashboard-grid');
    grid.classList.remove('is-entering');
    void grid.offsetWidth;
    grid.classList.add('is-entering');
  }

  function initSearch() {
    $('#search-form').addEventListener('submit', (event) => {
      event.preventDefault();
      search(input.value);
    });
    input.addEventListener('input', clearError);
    $('#error-close').addEventListener('click', () => { clearError(); input.focus(); });
    $('#locate-button').addEventListener('click', useMyLocation);

    renderRecentCities();
    document.addEventListener('click', (event) => {
      const button = event.target.closest('[data-city]');
      if (button) search(button.dataset.city);
    });
  }

  /* ---- °C / °F toggle ---- */
  function syncUnitButtons() {
    $$('[data-unit]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.unit === state.unit)));
  }
  function initUnits() {
    $$('[data-unit]').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.dataset.unit === state.unit) return;
      state.unit = btn.dataset.unit;
      saveStorage(STORAGE_UNIT, state.unit);
      syncUnitButtons();
      if (!state.weather) return;
      const scrollLeft = $('#hourly-list').scrollLeft;
      render();
      $('#hourly-list').scrollLeft = scrollLeft;
      setText('#live-status', `Temperatures now in ${state.unit === 'C' ? 'Celsius' : 'Fahrenheit'}.`);
    }));
    syncUnitButtons();
  }

  /* ---- Date ---- */
  function initDate() {
    const update = () => {
      const now = new Date();
      const iso = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
      const short = now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
      const long = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      [['#current-date', short], ['#current-date-mobile', long]].forEach(([selector, text]) => {
        setText(selector, text);
        $(selector).setAttribute('datetime', iso);
      });
      setText('#year', now.getFullYear());
      return iso;
    };
    let shown = update();
    setInterval(() => {
      const next = update();
      if (next !== shown) {
        shown = next;
        if (state.weather) renderDaily(state.weather);
      }
    }, 60_000);
  }

  /* ---- Navigation ---- */
  function initNavigation() {
    const button = $('#menu-button');
    const menu = $('#mobile-menu');
    const setMenu = (open) => {
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      $('#menu-icon').setAttribute('href', open ? '#i-close' : '#i-menu');
    };
    button.addEventListener('click', () => setMenu(menu.hidden));
    menu.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
    document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#site-header')) setMenu(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.hidden) { setMenu(false); button.focus(); }
    });
    window.matchMedia('(min-width: 768px)').addEventListener('change', (e) => { if (e.matches) setMenu(false); });

    document.querySelectorAll('a[href="#forecast"]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if ($('#forecast').hidden) {
          e.preventDefault();
          showError('Search a location first', 'Enter any city or town above, or click Use my location to view the forecast.');
          $('#home').scrollIntoView({ block: 'start' });
          input.focus();
        }
      });
    });

    const sections = ['home', 'forecast', 'about'].map((id) => document.getElementById(id));
    let queued = false;
    const spy = () => {
      queued = false;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      const visibleSections = sections.filter((s) => !s.hidden);
      const current = atBottom
        ? visibleSections[visibleSections.length - 1]
        : visibleSections.filter((s) => s.getBoundingClientRect().top <= 140).pop() || visibleSections[0];
      $$('[data-nav]').forEach((link) => {
        if (current && link.dataset.nav === current.id) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
      $('#site-header').classList.toggle('is-scrolled', window.scrollY > 8);
    };
    window.addEventListener('scroll', () => {
      if (!queued) { queued = true; requestAnimationFrame(spy); }
    }, { passive: true });
    spy();
  }

  /* ---- Hourly horizontal scrolling: touch, buttons, keyboard, mouse drag ---- */
  function updateArrows() {
    const list = $('#hourly-list');
    $('#hourly-prev').disabled = list.scrollLeft <= 2;
    $('#hourly-next').disabled = list.scrollLeft >= list.scrollWidth - list.clientWidth - 2;
  }
  function initHourlyScroll() {
    const list = $('#hourly-list');
    const page = (direction) => list.scrollBy({ left: direction * list.clientWidth * 0.75, behavior: 'smooth' });
    $('#hourly-prev').addEventListener('click', () => page(-1));
    $('#hourly-next').addEventListener('click', () => page(1));
    list.addEventListener('scroll', updateArrows, { passive: true });
    window.addEventListener('resize', updateArrows);
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      list.scrollBy({ left: e.key === 'ArrowRight' ? 180 : -180, behavior: 'smooth' });
    });

    let drag = null;
    list.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      drag = { x: e.clientX, left: list.scrollLeft };
      list.setPointerCapture(e.pointerId);
      list.classList.add('is-dragging');
    });
    list.addEventListener('pointermove', (e) => { if (drag) list.scrollLeft = drag.left - (e.clientX - drag.x); });
    const endDrag = () => { drag = null; list.classList.remove('is-dragging'); };
    list.addEventListener('pointerup', endDrag);
    list.addEventListener('pointercancel', endDrag);
    updateArrows();
  }

  /* ================================================================
     6. START-UP
     ================================================================ */
  initUnits();
  initWeatherAlert();
  initSearch();
  initDate();
  initNavigation();
  initHourlyScroll();

  const lastCity = readStorage(STORAGE_LAST);
  if (lastCity) {
    search(lastCity, { scroll: false });
  }
})();
