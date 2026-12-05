/* GeoMirror — popup UI logic. */
const $ = (id) => document.getElementById(id);
let refreshClickLocked = false;
let staleWatchTimer = null;

function fmtTime(ts) {
  if (!ts) return 'never';
  return new Date(ts).toLocaleString();
}

function sourceLabel(s) {
  return ({
    overpass: 'Residential street · OpenStreetMap',
    jitter: 'Nearby point · offset fallback',
    ipcenter: 'IP center',
  })[s] || s || '';
}

function render(snap) {
  if (!snap || typeof snap !== 'object') return;
  const { state, override, settings } = snap;
  const st = state || {};
  const ok = st.status === 'ok';
  const refreshing = st.status === 'refreshing';
  const dot = $('dot'), txt = $('statusText');

  if (staleWatchTimer) {
    clearTimeout(staleWatchTimer);
    staleWatchTimer = null;
  }

  if (refreshing) {
    dot.className = 'dot busy';
    txt.textContent = st.ip ? 'Refining street…' : 'Updating…';
    // Safety watchdog: if the service worker was terminated mid-refresh while
    // the popup is open, re-query to trigger stale-state recovery.
    staleWatchTimer = setTimeout(() => { load(); }, 16000);
  } else if (ok) {
    dot.className = 'dot ok';
    txt.textContent = 'Active';
  } else {
    dot.className = 'dot err';
    txt.textContent = st.lastError ? ('Error: ' + st.lastError) : 'Error';
  }

  $('ip').textContent = st.ip || '—';
  $('ipLoc').textContent = [st.ipCity, st.ipRegion, st.ipCountry].filter(Boolean).join(', ') || '—';
  $('isp').textContent = st.isp ? st.isp : '';

  const lat = (st.overrideLat != null) ? st.overrideLat : (override ? override.lat : null);
  const lon = (st.overrideLon != null) ? st.overrideLon : (override ? override.lon : null);
  $('addr').textContent = st.overrideAddress ||
    (lat != null ? lat.toFixed(5) + ', ' + lon.toFixed(5) : '—');
  $('coords').textContent = (lat != null) ? lat.toFixed(5) + ', ' + lon.toFixed(5) : '—';
  $('source').textContent = st.overrideSource
    ? sourceLabel(st.overrideSource) + (st.overrideRoad ? ' · ' + st.overrideRoad : '')
    : '';

  $('tz').textContent = (override && override.timezone) ? override.timezone
    : (st.ipTimezone ? st.ipTimezone + ' (no override)' : '—');
  $('lang').textContent = (override && override.locale) ? override.locale
    : (st.ipLocale ? st.ipLocale + ' (no override)' : '—');

  $('updated').textContent = fmtTime(st.lastUpdated);

  $('enabled').checked = settings ? settings.enabled !== false : true;
  $('tzEnabled').checked = settings ? settings.tzEnabled !== false : true;
  $('langEnabled').checked = settings ? settings.langEnabled !== false : true;
  $('fontEnabled').checked = settings ? settings.fontEnabled !== false : true;
  $('webrtcEnabled').checked = settings ? settings.webrtcEnabled !== false : true;
  if (settings) {
    $('accuracyM').value = settings.accuracyM;
    $('refreshMinutes').value = settings.refreshMinutes;
    $('ipToken').value = settings.ipToken || '';
  }
}

async function readStorageFallback() {
  try {
    const data = await chrome.storage.local.get(['state', 'override', 'settings']);
    return {
      state: data.state,
      override: data.override,
      settings: data.settings,
    };
  } catch (_) {
    return null;
  }
}

function send(msg, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError || !res) {
          finish(null);
        } else {
          finish(res);
        }
      });
    } catch (_) {
      finish(null);
    }
  });
}

async function load() {
  const snap = (await send({ type: 'GET_STATE' })) || (await readStorageFallback());
  if (snap) render(snap);
}

function bind(id, key, map) {
  $(id).addEventListener('change', async (e) => {
    let v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (map) v = map(v);
    const snap = await send({ type: 'SET_SETTINGS', patch: { [key]: v } });
    if (snap) render(snap);
    else await load();
  });
}

bind('enabled', 'enabled');
bind('tzEnabled', 'tzEnabled');
bind('langEnabled', 'langEnabled');
bind('fontEnabled', 'fontEnabled');
bind('webrtcEnabled', 'webrtcEnabled');
bind('accuracyM', 'accuracyM', (v) => Math.max(5, Math.min(500, +v || 30)));
bind('refreshMinutes', 'refreshMinutes', (v) => Math.max(30, Math.min(10080, +v || 360)));
bind('ipToken', 'ipToken', (v) => (v || '').trim());

// Clicking Refresh is always allowed (after a brief 500ms anti-bounce) so a
// user who just switched proxy/IP can cancel any slow in-flight refresh and
// immediately force a fresh detection.
$('refresh').addEventListener('click', async () => {
  if (refreshClickLocked) return;
  refreshClickLocked = true;
  $('refresh').disabled = true;
  $('dot').className = 'dot busy';
  $('statusText').textContent = 'Updating…';

  const snap = await send({ type: 'REFRESH' });
  if (snap) render(snap);

  setTimeout(() => {
    refreshClickLocked = false;
    $('refresh').disabled = false;
  }, 500);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.state || changes.override || changes.settings)) {
    load();
  }
});

load();
