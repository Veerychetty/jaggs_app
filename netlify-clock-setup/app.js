'use strict';

const SVC = '0000fff0-0000-1000-8000-00805f9b34fb';
const RX = '0000fff1-0000-1000-8000-00805f9b34fb';
const TX = '0000fff2-0000-1000-8000-00805f9b34fb';
const STORE = 'jaggs.netlify.control';

const el = (id) => document.getElementById(id);
const logEl = el('log');
let device = null;
let rx = null;
let tx = null;
let clockId = '';
let hello = null;
let setupStatus = null;
let busy = Promise.resolve();
let waiters = [];
let weatherTimer = 0;
let lastWeather = null;

function log(msg) {
  logEl.textContent = new Date().toLocaleTimeString() + '  ' + msg + '\n' + logEl.textContent;
}
function toast(text, ok = true) {
  const n = el('toast');
  n.textContent = text;
  n.style.display = 'block';
  n.style.borderColor = ok ? '#6ee7b7' : '#fb7185';
}
function icon(name) {
  return '<svg><use href="#i-' + name + '"/></svg>';
}
function setConnected(on) {
  const chip = el('connChip');
  chip.innerHTML = icon('bt') + '<span>' + (on ? 'Connected' : 'Offline') + '</span>';
  chip.classList.toggle('on', on);
  el('bleChip').innerHTML = icon('bt') + (on ? 'Bluetooth connected' : 'Bluetooth ready');
  ['btnSetup', 'btnRefresh', 'btnMode', 'btnMatrix', 'btnBright', 'btnTime',
    'btnAlarmSave', 'btnAlarmDel', 'btnPushWeather', 'btnPushQuote'].forEach((id) => {
    el(id).disabled = !on;
  });
  el('btnDisconnect').disabled = !on;
}
function loadSaved() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || '{}');
    if (s.lat) el('lat').value = s.lat;
    if (s.lon) el('lon').value = s.lon;
    if (s.city) el('city').value = s.city;
    if (s.ssid) el('ssid').value = s.ssid;
    if (s.name) el('displayName').value = s.name;
    if (s.apiKey) el('apiKey').value = s.apiKey;
    if (s.mode) el('mode').value = s.mode;
  } catch (_) {}
}
function saveLocal() {
  localStorage.setItem(STORE, JSON.stringify({
    lat: el('lat').value,
    lon: el('lon').value,
    city: el('city').value,
    ssid: el('ssid').value,
    name: el('displayName').value,
    apiKey: el('apiKey').value.trim(),
    mode: el('mode').value,
  }));
}
function phoneZone() {
  return {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata',
    utc_offset_minutes: -new Date().getTimezoneOffset(),
  };
}
function keyOk(key) {
  return /^[A-Za-z0-9_-]{8,96}$/.test(key);
}
function conditionFromCode(code) {
  if (code === 0) return 'Clear';
  if (code <= 3) return 'Cloudy';
  if (code <= 48) return 'Fog';
  if (code <= 57) return 'Drizzle';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Showers';
  if (code >= 95) return 'Storm';
  return 'Weather';
}

function parseJsonBytes(view) {
  const text = new TextDecoder().decode(view).replace(/\0/g, '').trim();
  return text ? JSON.parse(text) : {};
}

async function longRead() {
  const value = await tx.readValue();
  return parseJsonBytes(value);
}

function enqueue(task) {
  const run = busy.then(task, task);
  busy = run.catch(() => {});
  return run;
}

function waitReply(cmd, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(async () => {
      waiters = waiters.filter((w) => w !== waiter);
      try {
        const fallback = await longRead();
        if (matchesAck(fallback, cmd)) resolve(fallback);
        else reject(new Error('No reply for ' + cmd));
      } catch (e) {
        reject(new Error('No reply for ' + cmd));
      }
    }, timeoutMs);
    const waiter = { cmd, resolve: (msg) => { clearTimeout(timer); resolve(msg); }, reject };
    waiters.push(waiter);
  });
}

function matchesAck(msg, cmd) {
  if (!msg || !msg.cmd) return false;
  if (msg.cmd === cmd + '_ACK') return true;
  if (cmd === 'STATUS_GET' && msg.cmd === 'STATUS') return true;
  return false;
}

async function handleIncoming(msg) {
  if (!msg) return;
  if (msg.read) {
    msg = await longRead();
  }
  if (msg.need || msg.cmd === 'DATA_REQUEST') {
    supplyCompanion(msg).catch((e) => log('Companion data: ' + e.message));
    return;
  }
  if (msg.alarms === 'changed' && rx) {
    refreshAlarms().catch(() => {});
    return;
  }
  const waiter = waiters.find((w) => matchesAck(msg, w.cmd));
  if (waiter) {
    waiters = waiters.filter((w) => w !== waiter);
    waiter.resolve(msg);
  } else {
    log('Clock: ' + JSON.stringify(msg).slice(0, 180));
  }
}

async function writeJson(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj) + '\n');
  if (bytes.length > 4095) throw new Error('Command too long');
  for (let i = 0; i < bytes.length; i += 20) {
    await rx.writeValueWithResponse(bytes.slice(i, i + 20));
  }
}

async function request(cmd, payload) {
  if (!rx) throw new Error('Connect the clock first');
  return enqueue(async () => {
    const pending = waitReply(cmd);
    const body = payload === undefined ? { cmd } : { cmd, payload };
    log('→ ' + cmd);
    try {
      await writeJson(body);
    } catch (e) {
      waiters = [];
      if (/auth|security|privilege/i.test(e.message)) {
        throw new Error('Pairing needed. Enter the 6-digit OLED passkey, then retry.');
      }
      throw e;
    }
    const reply = await pending;
    if (reply.ok === false) throw new Error(reply.error || cmd + ' failed');
    return reply;
  });
}

async function connectBle() {
  if (!navigator.bluetooth) throw new Error('Use Chrome or Edge for Bluetooth');
  device = await navigator.bluetooth.requestDevice({
    filters: [{ namePrefix: 'JAGGS' }, { services: [SVC] }],
    optionalServices: [SVC],
  });
  log('Connecting ' + (device.name || 'clock'));
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(SVC);
  rx = await service.getCharacteristic(RX);
  tx = await service.getCharacteristic(TX);
  await tx.startNotifications();
  tx.addEventListener('characteristicvaluechanged', (ev) => {
    try { handleIncoming(parseJsonBytes(ev.target.value)); }
    catch (e) { log('Bad clock reply: ' + e.message); }
  });
  device.addEventListener('gattserverdisconnected', () => {
    rx = tx = null;
    clockId = '';
    clearInterval(weatherTimer);
    setConnected(false);
    log('Disconnected');
  });

  const helloAck = await request('HELLO');
  hello = helloAck.payload || {};
  if (hello.platform && hello.platform !== 'ESP32-C5') {
    throw new Error('This site controls the ESP32-C5 clock');
  }
  clockId = hello.clock_id || '';
  el('helloLine').innerHTML = '<span class="ok">HELLO ' + clockId + ' · firmware ' +
    (hello.firmware || '?') + ' · mode ' + (hello.mode || '?') + '</span>';
  await request('BLE_PAIR', { clock_id: clockId });
  await request('TIME_SYNC', { ...phoneZone(), unix_time: Math.floor(Date.now() / 1000) });
  setConnected(true);
  await refreshStatus();
  await refreshAlarms();
  startCompanionLoop();
  toast('Clock connected');
}

async function disconnectBle() {
  clearInterval(weatherTimer);
  if (device?.gatt?.connected) device.gatt.disconnect();
  rx = tx = null;
  setConnected(false);
}

async function refreshStatus() {
  const status = await request('STATUS_GET');
  const setup = await request('SETUP_STATUS_GET');
  setupStatus = setup.payload || {};
  const p = status.payload || {};
  const wifi = p.wifi || {};
  const rows = [
    ['clock', 'Clock', p.clock_id || clockId || '—'],
    ['spark', 'Mode', p.mode || setupStatus.mode || '—'],
    ['wifi', 'Wi-Fi', wifi.connected || setupStatus.wifi_connected ? (setupStatus.connected_ssid || wifi.ip || 'connected') : 'disconnected'],
    ['pin', 'City', p.city || '—'],
    ['key', 'Weather key', setupStatus.has_open_meteo_key ? 'saved' : 'missing'],
    ['cloud', 'Weather every', (setupStatus.weather_interval_min || 10) + ' min'],
    ['sun', 'Temp', p.weather?.valid ? p.weather.temperature + '°C' : 'no reading'],
    ['smile', 'Name', p.name || '—'],
  ];
  el('statusGrid').innerHTML = rows.map(([ic, k, v]) =>
    '<div><span class="mini">' + icon(ic) + '</span><small>' + k + '</small>' + String(v) + '</div>').join('');
  if (p.mode) el('liveMode').value = p.mode;
  if (p.display_mode) {
    el('matrix').value = p.display_mode;
    selectFace(p.display_mode);
  }
  if (typeof p.brightness === 'number') {
    el('brightness').value = p.brightness;
    el('brightVal').textContent = p.brightness;
  }
  el('deviceName').textContent = p.name || clockId || 'JAGGS Clock';
  el('modeChip').innerHTML = icon('spark') + (p.mode || setupStatus.mode || 'Mode —');
  el('wifiChip').innerHTML = icon('wifi') + (wifi.connected || setupStatus.wifi_connected
    ? (setupStatus.connected_ssid || 'Wi-Fi online')
    : 'Wi-Fi off');
  if (p.weather?.valid) {
    el('clockWeather').textContent = p.weather.temperature + '°C on clock';
  }
  if (p.city) el('weatherCity').textContent = p.city;
}

async function sendSetup() {
  saveLocal();
  const mode = el('mode').value;
  const payload = {
    version: 1,
    mode,
    time: {
      unix_seconds: Math.floor(Date.now() / 1000),
      ...phoneZone(),
      format: '24h',
    },
  };
  const name = el('displayName').value.trim();
  if (name) payload.display_name = name;
  const lat = Number(el('lat').value);
  const lon = Number(el('lon').value);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    payload.location = { latitude: lat, longitude: lon, city: el('city').value.trim() || 'Saved location' };
  }
  const ssid = el('ssid').value.trim();
  if (ssid && mode !== 'COMPANION') {
    payload.wifi = { ssid, password: el('password').value };
  }
  const apiKey = el('apiKey').value.trim();
  if (apiKey) {
    if (!keyOk(apiKey)) throw new Error('API key must be 8–96 letters, numbers, _ or -');
    payload.weather = { api_key: apiKey };
  }
  const ack = await request('PROVISION_SET', payload);
  if (apiKey) await request('API_KEY_SET', { provider: 'open-meteo', api_key: apiKey, fetch_interval_minutes: 10 });
  el('password').value = '';
  if (mode === 'NETWORK' || mode === 'ADAPTIVE') {
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const st = await request('SETUP_STATUS_GET');
      if (st.payload?.wifi_connected) {
        toast('Clock joined ' + (st.payload.connected_ssid || ssid));
        break;
      }
    }
  }
  await refreshStatus();
  startCompanionLoop();
  toast('Setup saved · ' + (ack.payload?.mode || mode));
}

function alarmLabel(row, i) {
  const hour = String(row[0]).padStart(2, '0');
  const minute = String(row[1]).padStart(2, '0');
  const on = row[3] ? 'ON' : 'OFF';
  return 'Alarm ' + (i + 1) + ' · ' + hour + ':' + minute + ' · ' + on;
}

async function refreshAlarms() {
  const ack = await request('ALARM_LIST_GET');
  const rows = ack.payload?.alarms || [];
  el('alarmList').textContent = rows.length ? 'Tap an alarm to edit it.' : 'No alarm rows returned';
  el('alarmCards').innerHTML = rows.map((row, i) => {
    const time = String(row[0]).padStart(2, '0') + ':' + String(row[1]).padStart(2, '0');
    const days = row[2] === 62 ? 'Weekdays' : row[2] === 65 ? 'Weekends' : 'Every day';
    const on = row[3] ? 'On clock' : 'Off';
    const active = Number(el('alarmId').value) === i ? ' active' : '';
    return '<button type="button" class="alarm-card' + active + '" data-alarm="' + i + '"><span class="ico">' +
      icon('alarm') + '</span><span><strong>' + time + '</strong>Alarm ' + (i + 1) + ' · ' + days + ' · ' + on + '</span></button>';
  }).join('');
  el('alarmCards').querySelectorAll('[data-alarm]').forEach((btn) => {
    btn.onclick = () => {
      el('alarmId').value = btn.dataset.alarm;
      refreshAlarms().catch(() => {});
    };
  });
  const current = rows[Number(el('alarmId').value)];
  if (current) {
    el('alarmHour').value = current[0];
    el('alarmMinute').value = current[1];
    el('alarmOn').checked = !!current[3];
    el('alarmRepeat').value = [127, 62, 65].includes(current[2]) ? String(current[2]) : '127';
  }
}

async function fetchWeather() {
  const lat = Number(el('lat').value);
  const lon = Number(el('lon').value);
  const key = el('apiKey').value.trim();
  const host = key ? 'https://customer-api.open-meteo.com' : 'https://api.open-meteo.com';
  let url = host + '/v1/forecast?latitude=' + lat + '&longitude=' + lon +
    '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m' +
    '&hourly=temperature_2m,precipitation_probability,weather_code&forecast_hours=6&timezone=auto';
  if (key) url += '&apikey=' + encodeURIComponent(key);
  const data = await fetch(url).then((r) => {
    if (!r.ok) throw new Error('Open-Meteo HTTP ' + r.status);
    return r.json();
  });
  const now = Math.floor(Date.now() / 1000);
  const hourly = [];
  const times = data.hourly?.time || [];
  for (let i = 0; i < Math.min(6, times.length); i++) {
    hourly.push({
      time: Math.floor(new Date(times[i]).getTime() / 1000),
      temperature: data.hourly.temperature_2m[i],
      rain_probability: data.hourly.precipitation_probability?.[i] ?? 0,
      weather_code: data.hourly.weather_code[i],
    });
  }
  lastWeather = {
    generated_at: now,
    valid_until: now + 3600,
    current: {
      temperature: data.current.temperature_2m,
      feels_like: data.current.apparent_temperature,
      humidity: data.current.relative_humidity_2m,
      wind_speed: data.current.wind_speed_10m,
      rain_probability: hourly[0]?.rain_probability ?? 0,
      weather_code: data.current.weather_code,
      condition: conditionFromCode(data.current.weather_code),
    },
    next_hour: hourly[0] ? {
      temperature: hourly[0].temperature,
      rain_probability: hourly[0].rain_probability,
      weather_code: hourly[0].weather_code,
    } : undefined,
    hourly,
  };
  const c = lastWeather.current;
  el('weatherGrid').innerHTML = [
    ['sun', 'Temp', c.temperature + '°C'],
    ['spark', 'Feels', c.feels_like + '°C'],
    ['drop', 'Humidity', c.humidity + '%'],
    ['rain', 'Rain', c.rain_probability + '%'],
    ['cloud', 'Sky', c.condition],
    ['wind', 'Source', key ? 'customer Open-Meteo' : 'free Open-Meteo'],
  ].map(([ic, k, v]) => '<div><span class="mini">' + icon(ic) + '</span><small>' + k + '</small>' + v + '</div>').join('');
  const skyIcon = c.condition === 'Clear' ? 'sun' : c.condition === 'Storm' ? 'storm' :
    ['Rain', 'Drizzle', 'Showers'].includes(c.condition) ? 'rain' : 'cloud';
  el('weatherIcon').innerHTML = icon(skyIcon);
  el('weatherTemp').textContent = Math.round(c.temperature) + '°';
  el('weatherSky').textContent = c.condition + ' · rain ' + c.rain_probability + '%';
  el('weatherCity').textContent = el('city').value || 'Saved location';
  el('clockWeather').textContent = Math.round(c.temperature) + '° · ' + c.condition;
  return lastWeather;
}

async function pushWeather() {
  const bundle = lastWeather && lastWeather.valid_until > Math.floor(Date.now() / 1000)
    ? lastWeather : await fetchWeather();
  bundle.generated_at = Math.floor(Date.now() / 1000);
  bundle.valid_until = bundle.generated_at + 3600;
  await request('WEATHER_BUNDLE', bundle);
  toast('Weather sent to clock');
}

async function pushQuote() {
  const content = el('quoteText').value.trim();
  if (!content) throw new Error('Type a quote first');
  await request('CONTENT_BUNDLE', { content, generated_at: Math.floor(Date.now() / 1000) });
  toast('Quote sent');
}

async function supplyCompanion(msg) {
  const mode = setupStatus?.mode || hello?.mode;
  if (!['COMPANION', 'ADAPTIVE'].includes(mode)) return;
  const payload = msg.payload || {};
  if (payload.time) {
    await request('TIME_SYNC', { ...phoneZone(), unix_time: Math.floor(Date.now() / 1000) });
  }
  if (payload.weather || msg.need === 'weather' || msg.need === 'both') await pushWeather();
  if (payload.content || msg.need === 'content' || msg.need === 'both') {
    try { await pushQuote(); } catch (_) {}
  }
}

function startCompanionLoop() {
  clearInterval(weatherTimer);
  weatherTimer = setInterval(() => {
    const mode = setupStatus?.mode || el('mode').value;
    if (rx && (mode === 'COMPANION' || mode === 'ADAPTIVE')) {
      fetchWeather().catch((e) => log('Weather refresh: ' + e.message));
    }
  }, 10 * 60 * 1000);
}

const PAGES = ['clock', 'faces', 'alarms', 'weather', 'settings'];
let pageIndex = 0;
let setupStep = 0;

function showPage(name) {
  pageIndex = Math.max(0, PAGES.indexOf(name));
  document.querySelectorAll('.page').forEach((p) => {
    p.classList.toggle('active', p.dataset.page === PAGES[pageIndex]);
  });
  document.querySelectorAll('#tabbar button').forEach((b) => {
    b.classList.toggle('active', b.dataset.goto === PAGES[pageIndex]);
  });
  const page = document.querySelector('.page.active');
  el('pageTitle').textContent = page?.dataset.title || 'My Clock';
  el('dots').innerHTML = PAGES.map((_, i) => '<span class="' + (i === pageIndex ? 'on' : '') + '"></span>').join('');
  window.scrollTo(0, 0);
}

function showSetup(step) {
  setupStep = Math.max(0, Math.min(3, step));
  document.querySelectorAll('.mini-tab').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.setup) === setupStep);
  });
  document.querySelectorAll('[data-setup-panel]').forEach((p) => {
    p.classList.toggle('hidden', Number(p.dataset.setupPanel) !== setupStep);
  });
  el('setupPrev').disabled = setupStep === 0;
  el('setupNext').textContent = setupStep === 3 ? 'Done' : 'Next';
}

function selectFace(mode) {
  el('matrix').value = mode;
  document.querySelectorAll('.face-card').forEach((b) => {
    b.classList.toggle('active', b.dataset.face === mode);
  });
  const labels = { clock: 'Digital', weather: 'Weather', quote: 'Quotes', date: 'Date', emoji: 'Emoji', both: 'Auto' };
  el('faceLabel').textContent = labels[mode] || 'Digital';
}

function tickClock() {
  const now = new Date();
  el('clockTime').textContent = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
}

document.querySelectorAll('[data-goto]').forEach((btn) => {
  btn.onclick = () => showPage(btn.dataset.goto);
});
document.querySelectorAll('.face-card').forEach((btn) => {
  btn.onclick = () => selectFace(btn.dataset.face);
});
document.querySelectorAll('.mini-tab').forEach((btn) => {
  btn.onclick = () => showSetup(Number(btn.dataset.setup));
});
el('setupPrev').onclick = () => showSetup(setupStep - 1);
el('setupNext').onclick = () => showSetup(setupStep === 3 ? 0 : setupStep + 1);
el('brightness').oninput = () => { el('brightVal').textContent = el('brightness').value; };

let touchX = 0;
el('pager').addEventListener('touchstart', (e) => { touchX = e.changedTouches[0].clientX; }, { passive: true });
el('pager').addEventListener('touchend', (e) => {
  const dx = e.changedTouches[0].clientX - touchX;
  if (Math.abs(dx) < 60) return;
  if (dx < 0 && pageIndex < PAGES.length - 1) showPage(PAGES[pageIndex + 1]);
  if (dx > 0 && pageIndex > 0) showPage(PAGES[pageIndex - 1]);
}, { passive: true });

showPage('clock');
showSetup(0);
tickClock();
setInterval(tickClock, 1000);

el('btnConnect').onclick = () => connectBle().catch((e) => { toast(e.message, false); log(e.message); });
el('btnDisconnect').onclick = () => disconnectBle();
el('btnSetup').onclick = () => sendSetup().catch((e) => { toast(e.message, false); log(e.message); });
el('btnRefresh').onclick = () => refreshStatus().catch((e) => { toast(e.message, false); log(e.message); });
el('btnMode').onclick = () => request('DEVICE_MODE_SET', { mode: el('liveMode').value })
  .then(() => refreshStatus()).then(() => toast('Mode updated'))
  .catch((e) => { toast(e.message, false); log(e.message); });
el('btnMatrix').onclick = () => request('DISPLAY_MODE_SET', { mode: el('matrix').value })
  .then(() => toast('Matrix updated')).catch((e) => { toast(e.message, false); log(e.message); });
el('btnBright').onclick = () => request('BRIGHTNESS_SET', { mode: 'manual', level: Number(el('brightness').value) })
  .then(() => toast('Brightness updated')).catch((e) => { toast(e.message, false); log(e.message); });
el('btnTime').onclick = () => request('TIME_SYNC', { ...phoneZone(), unix_time: Math.floor(Date.now() / 1000) })
  .then(() => toast('Time synced')).catch((e) => { toast(e.message, false); log(e.message); });
el('btnAlarmSave').onclick = () => request('ALARM_SET', {
  id: Number(el('alarmId').value),
  enabled: el('alarmOn').checked,
  hour: Number(el('alarmHour').value),
  minute: Number(el('alarmMinute').value),
  repeat_mask: Number(el('alarmRepeat').value),
  snooze_minutes: 10,
  melody: 0,
}).then(() => refreshAlarms()).then(() => toast('Alarm saved'))
  .catch((e) => { toast(e.message, false); log(e.message); });
el('btnAlarmDel').onclick = () => request('ALARM_DELETE', { id: Number(el('alarmId').value) })
  .then(() => refreshAlarms()).then(() => toast('Alarm deleted'))
  .catch((e) => { toast(e.message, false); log(e.message); });
el('alarmId').onchange = () => { if (rx) refreshAlarms().catch(() => {}); };
el('btnGps').onclick = () => {
  if (!navigator.geolocation) return toast('GPS not available', false);
  navigator.geolocation.getCurrentPosition((p) => {
    el('lat').value = p.coords.latitude.toFixed(4);
    el('lon').value = p.coords.longitude.toFixed(4);
    toast('GPS filled. Save setup to the clock.');
  }, (e) => toast(e.message, false), { enableHighAccuracy: true, timeout: 12000 });
};
el('btnPreviewWeather').onclick = () => fetchWeather().then(() => toast('Open-Meteo preview ready'))
  .catch((e) => { toast(e.message, false); log(e.message); });
el('btnPushWeather').onclick = () => pushWeather().catch((e) => { toast(e.message, false); log(e.message); });
el('btnPushQuote').onclick = () => pushQuote().catch((e) => { toast(e.message, false); log(e.message); });

if (/iPad|iPhone|iPod/.test(navigator.userAgent)) el('iosWarn').classList.remove('hidden');
if (!navigator.bluetooth) el('bleWarn').classList.remove('hidden');
loadSaved();
fetchWeather().catch((e) => log('Open-Meteo preview: ' + e.message));

let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  el('btnInstall').classList.remove('hidden');
});
el('btnInstall').onclick = async () => {
  if (!installEvent) {
    toast('Use Chrome menu → Install app, or Add to Home screen');
    return;
  }
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null;
  el('btnInstall').classList.add('hidden');
};
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((e) => log('Install support: ' + e.message));
}

function liftNavForNetlifyBadge() {
  const badge = document.getElementById('nl-badge-frame') ||
    document.querySelector('iframe[id*="nl-badge"], iframe[src*="netlify"]');
  const hosted = /(^|\.)netlify\.app$/i.test(location.hostname) || !!badge;
  document.documentElement.style.setProperty('--overlay-gap', hosted || badge ? '76px' : '0px');
}
liftNavForNetlifyBadge();
new MutationObserver(liftNavForNetlifyBadge).observe(document.documentElement, { childList: true, subtree: true });
