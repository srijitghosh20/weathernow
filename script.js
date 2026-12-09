/**
 * WeatherNow: front-end logic (vanilla JavaScript, no dependencies).
 *
 * Sections
 *   1. Configuration
 *   2. WeatherService (AWS API Gateway + Lambda)
 *   3. Formatting & safety helpers
 *   4. Renderers
 *   5. UI controllers (search, units, navigation, hourly scrolling)
 *   6. Start-up
 */
(() => {
  'use strict';

  /* ================================================================
     1. CONFIGURATION
     Default endpoint '/api/weather' routes through CloudFront to
     Amazon API Gateway on the same origin. Override with
     window.WEATHERNOW_CONFIG = { apiUrl: 'https://...' } if needed.
     ================================================================ */
  const API_ENDPOINT = (window.WEATHERNOW_CONFIG && window.WEATHERNOW_CONFIG.apiUrl) || '/api/weather';
  const REQUEST_TIMEOUT_MS = 12000;
  const DEFAULT_CITY = 'Kolkata';

  const FEATURED_CITIES = ['Kolkata', 'Delhi', 'Mumbai', 'London', 'New York', 'Tokyo'];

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
  const WeatherService = {
    listCities: () => [...FEATURED_CITIES],

    async getWeather(query) {
      const trimmed = query.trim();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      try {
        const url = `${API_ENDPOINT}?city=${encodeURIComponent(trimmed)}`;
        const response = await fetch(url, {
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
          err.detail = payload && payload.error ? String(payload.error) : 'Please enter a valid city name.';
          throw err;
        }
        if (!response.ok) {
          throw new Error(`HTTP_${response.status}`);
        }
        if (!payload || !payload.current || !Array.isArray(payload.days) || !Array.isArray(payload.hourly)) {
          throw new Error('INVALID_RESPONSE');
        }
        return payload;
      } finally {
        clearTimeout(timer);
      }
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

  const state = {
    unit: readPreference('weathernow-unit') === 'F' ? 'F' : 'C',
    weather: null,
    requestId: 0,
  };

  function readPreference(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function savePreference(key, value) {
    try { localStorage.setItem(key, value); } catch { /* storage can be blocked */ }
  }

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

    setText('#visibility', c.visibilityKm);
    $('#visibility-bar').style.width = `${clamp(c.visibilityKm / 20 * 100, 4, 100)}%`;
    setText('#visibility-note', c.visibilityKm >= 10 ? 'Clear view' : c.visibilityKm >= 5 ? 'Slightly reduced' : 'Reduced visibility');

    setText('#pressure', c.pressureHpa);
    const share = clamp((c.pressureHpa - 980) / 60 * 100, 0, 100);
    $('#pressure-arc').style.strokeDasharray = `${share} 100`;
    setText('#pressure-note', c.pressureHpa < 1009 ? 'Below average' : c.pressureHpa > 1017 ? 'Above average' : 'Near average');

    const uvMarker = $('#uv-marker');
    if (c.uv === null || c.uv === undefined) {
      setText('#uv', '--');
      setText('#uv-level', 'Unavailable');
      setText('#uv-note', 'UV index is not provided by the current weather endpoint');
      uvMarker.hidden = true;
    } else {
      const uv = uvInfo(c.uv);
      setText('#uv', c.uv);
      setText('#uv-level', uv.level);
      setText('#uv-note', uv.advice);
      uvMarker.hidden = false;
      uvMarker.style.left = `${clamp(c.uv / 11 * 100, 0, 100)}%`;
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

  /** Redraws everything from state. Used for new cities and unit changes. */
  function render() {
    const w = state.weather;
    if (!w) return;
    renderCurrent(w);
    renderMetrics(w);
    renderHourly(w);
    renderDaily(w);
    renderHighlights(w);
    renderAnnualChart();
    renderWeatherAlert(w);
    $$('[data-city]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.city === w.city)));
  }

  /* ================================================================
     ANNUAL WEATHER TRENDS
     Historical 1991-2020 monthly climate normals (always in °C/mm).
     ================================================================ */
  const TCC_PAGE = 'https://ds.data.jma.go.jp/tcc/tcc/products/climate/climatview/graph_mkhtml_nrm.php?m=1&n=';
  const tccSource = (id) => ({ name: 'Japan Meteorological Agency, Tokyo Climate Center', url: `${TCC_PAGE}${id}` });

  const HEATHROW_MAX = [8.42, 8.98, 11.73, 15.00, 18.37, 21.57, 23.89, 23.40, 20.22, 15.81, 11.47, 8.79];
  const HEATHROW_MIN = [2.68, 2.65, 4.14, 6.03, 9.08, 12.03, 14.18, 14.06, 11.62, 8.78, 5.26, 3.08];

  const CLIMATE_NORMALS = {
    Kolkata: {
      station: 'Alipore', source: tccSource(42807),
      temperature: [19.9, 23.8, 28.2, 30.6, 31.2, 30.6, 29.5, 29.4, 29.4, 28.3, 25.1, 21.1],
      precipitation: [11.9, 23.8, 37.6, 55.5, 129.4, 279.1, 387.8, 369.9, 319.2, 177.1, 34.8, 6.0],
    },
    Delhi: {
      station: 'New Delhi (Safdarjung)', source: tccSource(42182),
      temperature: [13.9, 17.6, 22.9, 29.1, 32.7, 33.3, 31.5, 30.4, 29.6, 26.2, 20.5, 15.6],
      precipitation: [20.0, 25.6, 21.4, 13.0, 26.1, 87.8, 197.2, 226.1, 131.1, 17.1, 5.4, 11.4],
    },
    Mumbai: {
      station: 'Colaba', source: tccSource(43057),
      temperature: [24.9, 25.5, 27.3, 29.2, 30.7, 29.3, 27.7, 27.5, 27.9, 29.1, 28.7, 26.7],
      precipitation: [0.6, 1.0, 1.3, 0.8, 6.0, 516.5, 790.5, 483.3, 352.8, 86.3, 8.8, 2.8],
    },
    London: {
      station: 'Heathrow',
      source: { name: 'Met Office', url: 'https://www.metoffice.gov.uk/research/climate/maps-and-data/location-specific-long-term-averages/gcpsvg3nc' },
      note: 'Average temperature is the midpoint of the mean daily maximum and minimum.',
      temperature: HEATHROW_MAX.map((max, i) => (max + HEATHROW_MIN[i]) / 2),
      precipitation: [58.83, 44.96, 38.78, 42.31, 45.91, 47.25, 45.80, 52.78, 49.61, 65.07, 66.63, 57.05],
    },
    'New York': {
      station: 'LaGuardia Airport', source: tccSource(72503),
      temperature: [1.2, 2.2, 5.9, 11.8, 17.4, 22.7, 26.0, 25.2, 21.4, 15.1, 9.3, 4.3],
      precipitation: [82.7, 74.1, 102.1, 97.4, 91.3, 102.8, 107.3, 111.9, 97.8, 97.0, 79.8, 104.6],
    },
    Tokyo: {
      station: 'Tokyo', source: tccSource(47662),
      temperature: [5.4, 6.1, 9.4, 14.3, 18.8, 21.9, 25.7, 26.9, 23.3, 18.0, 12.5, 7.7],
      precipitation: [59.7, 56.5, 116.0, 133.7, 139.7, 167.8, 156.2, 154.7, 224.9, 234.8, 96.3, 57.9],
    },
  };

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const ANNUAL_VIEWS = {
    temperature: { unit: '°C', legend: 'Average temperature (°C), line', axis: 'Temperature (°C)', title: 'Average temperature' },
    precipitation: { unit: 'mm', legend: 'Total precipitation (mm), bars', axis: 'Precipitation (mm)', title: 'Average total precipitation' },
  };

  const annual = { view: 'temperature', active: null, geometry: null };

  function annualScale(values) {
    const low = Math.min(0, ...values);
    const high = Math.max(...values);
    const rough = (high - low) / 5 || 1;
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].find((m) => m * magnitude >= rough) * magnitude;
    return { min: Math.floor(low / step) * step, max: Math.ceil(high / step) * step, step };
  }

  function drawAnnualChart() {
    if (!state.weather) return;
    const data = CLIMATE_NORMALS[state.weather.city];
    const svg = $('#annual-svg');
    const width = $('#annual-chart').clientWidth;
    const height = $('#annual-chart').clientHeight;
    hideAnnualTooltip();
    if (!data || !width) { svg.innerHTML = ''; annual.geometry = null; return; }

    const values = data[annual.view];
    const slot = (width - 40) / 12;
    const rotate = slot < 32;
    const margin = { top: 12, right: 4, bottom: rotate ? 38 : 28, left: 36 };
    const plotHeight = height - margin.top - margin.bottom;
    const { min, max, step } = annualScale(values);
    const x = (i) => margin.left + slot * (i + 0.5);
    const y = (v) => margin.top + plotHeight * (1 - (v - min) / (max - min));
    const baseline = y(min);

    let marks = '';
    for (let tick = min; tick <= max + step / 1000; tick += step) {
      marks += `<line class="annual-grid" x1="${margin.left}" x2="${width - margin.right}" y1="${y(tick)}" y2="${y(tick)}"/>
        <text class="annual-tick" x="${margin.left - 8}" y="${y(tick) + 4}" text-anchor="end">${Number(tick.toFixed(1))}</text>`;
    }
    marks += `<line class="annual-baseline" x1="${margin.left}" x2="${width - margin.right}" y1="${baseline}" y2="${baseline}"/>`;
    marks += `<line id="annual-guide" class="annual-guide" y1="${margin.top}" y2="${baseline}" visibility="hidden"/>`;

    if (annual.view === 'temperature') {
      marks += `<path class="annual-line" d="${values.map((v, i) => `${i ? 'L' : 'M'}${x(i)} ${y(v)}`).join(' ')}"/>`;
      marks += values.map((v, i) => `<circle class="annual-point" data-index="${i}" cx="${x(i)}" cy="${y(v)}" r="${slot < 32 ? 4 : 5}"/>`).join('');
    } else {
      const barWidth = Math.min(34, slot * 0.64);
      marks += values.map((v, i) => {
        const top = y(v);
        const r = Math.min(4, barWidth / 2, baseline - top);
        const left = x(i) - barWidth / 2;
        return `<path class="annual-bar" data-index="${i}" d="M${left} ${baseline}V${top + r}Q${left} ${top} ${left + r} ${top}H${left + barWidth - r}Q${left + barWidth} ${top} ${left + barWidth} ${top + r}V${baseline}Z"/>`;
      }).join('');
    }

    marks += MONTHS.map((month, i) => {
      const label = slot >= 70 ? month : month.slice(0, 3);
      return rotate
        ? `<text class="annual-tick" text-anchor="end" transform="translate(${x(i) + 4} ${baseline + 10}) rotate(-90)">${label}</text>`
        : `<text class="annual-tick" text-anchor="middle" x="${x(i)}" y="${baseline + 19}">${label}</text>`;
    }).join('');

    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.innerHTML = marks;
    annual.geometry = { values, slot, margin, width, x, y };
  }

  function showAnnualTooltip(index) {
    const g = annual.geometry;
    if (!g) return;
    annual.active = index;
    const unit = ANNUAL_VIEWS[annual.view].unit;
    const text = `${g.values[index].toFixed(1)} ${unit}`;
    const guide = $('#annual-guide');
    guide.setAttribute('x1', g.x(index));
    guide.setAttribute('x2', g.x(index));
    guide.setAttribute('visibility', 'visible');
    $$('.annual-bar').forEach((bar) => bar.classList.toggle('is-active', Number(bar.dataset.index) === index));
    const tip = $('#annual-tooltip');
    tip.innerHTML = `<strong>${escapeHtml(text)}</strong>${escapeHtml(MONTHS[index])}`;
    tip.hidden = false;
    tip.style.left = `${clamp(g.x(index), tip.offsetWidth / 2, g.width - tip.offsetWidth / 2)}px`;
    setText('#annual-readout', `${MONTHS[index]}: ${text}`);
  }

  function hideAnnualTooltip() {
    annual.active = null;
    $('#annual-tooltip').hidden = true;
    $('#annual-guide')?.setAttribute('visibility', 'hidden');
    $$('.annual-bar').forEach((bar) => bar.classList.remove('is-active'));
  }

  function renderAnnualChart() {
    if (!state.weather) return;
    const { city } = state.weather;
    const data = CLIMATE_NORMALS[city];
    const view = ANNUAL_VIEWS[annual.view];

    $('#annual-trends .annual').dataset.view = annual.view;
    setText('#annual-city', city);
    setText('#annual-legend-text', view.legend);
    setText('#annual-y-title', view.axis);
    $$('[data-annual-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.annualView === annual.view)));
    $('#annual-svg').setAttribute('aria-label', `${view.title} by month in ${city}. Use the left and right arrow keys to read each month.`);

    if (data) {
      $('#annual-source').innerHTML = `Source: <a href="${escapeHtml(data.source.url)}" target="_blank" rel="noopener">${escapeHtml(data.source.name)}</a>, 1991 to 2020 climate normals, ${escapeHtml(data.station)} station. ${escapeHtml(data.note || '')}`;
      $('#annual-table').innerHTML = `<caption>${escapeHtml(city)} monthly climate, 1991 to 2020</caption>
        <thead><tr><th scope="col">Month</th><th scope="col">Average temperature (°C)</th><th scope="col">Total precipitation (mm)</th></tr></thead>
        <tbody>${MONTHS.map((m, i) => `<tr><th scope="row">${m}</th><td>${data.temperature[i].toFixed(1)}</td><td>${data.precipitation[i].toFixed(1)}</td></tr>`).join('')}</tbody>`;
    } else {
      setText('#annual-source', `Historical 1991 to 2020 climate normals are currently available for ${FEATURED_CITIES.join(', ')}.`);
      $('#annual-table').innerHTML = '';
    }
    drawAnnualChart();
  }

  function initAnnualChart() {
    $$('[data-annual-view]').forEach((button) => button.addEventListener('click', () => {
      annual.view = button.dataset.annualView;
      renderAnnualChart();
    }));

    const svg = $('#annual-svg');
    const pick = (event) => {
      const g = annual.geometry;
      if (!g) return;
      const offset = event.clientX - svg.getBoundingClientRect().left - g.margin.left;
      showAnnualTooltip(clamp(Math.floor(offset / g.slot), 0, 11));
    };
    svg.addEventListener('pointermove', pick);
    svg.addEventListener('pointerdown', pick);
    svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hideAnnualTooltip(); });
    svg.addEventListener('blur', hideAnnualTooltip);
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { hideAnnualTooltip(); return; }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const start = e.key === 'ArrowRight' ? 0 : 11;
      showAnnualTooltip(annual.active === null ? start : clamp(annual.active + (e.key === 'ArrowRight' ? 1 : -1), 0, 11));
    });

    let lastWidth = 0;
    new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (width !== lastWidth) { lastWidth = width; drawAnnualChart(); }
    }).observe($('#annual-chart'));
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
      search(state.weather ? state.weather.city : DEFAULT_CITY, { scroll: false });
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#weather-alert').hidden) hideAlertPopup(); });
  }

  /* ================================================================
     5. UI CONTROLLERS
     ================================================================ */

  /* ---- Search ---- */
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

  async function search(query, { scroll = true } = {}) {
    const term = query.trim();
    clearError();
    const requestId = ++state.requestId;

    if (!term) {
      setLoading(false);
      showError('Enter a city name', `Try any city worldwide, such as ${WeatherService.listCities().slice(0, 3).join(', ')}.`);
      input.focus();
      return;
    }

    setLoading(true);
    try {
      const weather = await WeatherService.getWeather(term);
      if (requestId !== state.requestId) return;
      state.weather = weather;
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
        showError(`City not found: "${term}"`, `Check the spelling, or add a country code like "London, UK".${fallbackNote}`);
      } else if (error.message === 'INVALID_CITY') {
        showError('Invalid city name', `${error.detail}${fallbackNote}`);
      } else {
        showError('Weather could not be loaded', `Check your connection or API deployment, then try again.${fallbackNote}`);
      }
      if (!state.weather) {
        setText('#city-name', 'Weather unavailable');
        setText('#country-name', 'Unable to reach weather API');
        showAlertUnavailable(term);
      }
    } finally {
      if (requestId === state.requestId) setLoading(false);
    }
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

    const cities = WeatherService.listCities();
    $('#city-list').innerHTML = cities.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');
    $('#quick-cities').innerHTML = cities.map((c) => `<button type="button" class="chip" data-city="${escapeHtml(c)}" aria-pressed="false">${escapeHtml(c)}</button>`).join('');
    $('#footer-cities').innerHTML = cities.map((c) => `<li><button type="button" class="footer-link" data-city="${escapeHtml(c)}">${escapeHtml(c)}</button></li>`).join('');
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
      savePreference('weathernow-unit', state.unit);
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

    const sections = ['home', 'forecast', 'about'].map((id) => document.getElementById(id));
    let queued = false;
    const spy = () => {
      queued = false;
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      const current = atBottom ? sections[2] : sections.filter((s) => s.getBoundingClientRect().top <= 140).pop() || sections[0];
      $$('[data-nav]').forEach((link) => {
        if (link.dataset.nav === current.id) link.setAttribute('aria-current', 'true');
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
  initAnnualChart();
  initWeatherAlert();
  initSearch();
  initDate();
  initNavigation();
  initHourlyScroll();
  setText('#city-name', DEFAULT_CITY);
  setText('#country-name', 'Loading live weather...');
  search(DEFAULT_CITY, { scroll: false });
})();
