/* GeoMirror — background service worker.
 *
 * Responsibilities:
 *  - Detect the exit-IP geolocation (through the user's proxy) quickly and
 *    reliably via concurrent provider lookup with full-body timeouts and cache
 *    bypass.
 *  - Apply IP + timezone + locale + Accept-Language + interim coordinate in
 *    Phase 1 immediately, then refine to a nearby OSM residential road and
 *    display address in Phase 2 within a strict deadline.
 *  - Support abortable single-flight refreshes so switching IP and clicking
 *    Refresh always cancels any stalled in-flight request immediately.
 *  - Auto-heal stale "refreshing" states if Chrome killed the service worker
 *    mid-refresh.
 *  - Manage the dynamic Accept-Language declarativeNetRequest rule independently
 *    of the location-spoof toggle.
 */
importScripts('lib/geo.js', 'lib/providers.js', 'lib/locale.js');

const DEFAULT_SETTINGS = {
  enabled: true,
  accuracyM: 30,          // reported accuracy in meters (GPS-like)
  refreshMinutes: 360,    // re-detect every 6h
  ipToken: '',            // optional ipinfo.io token for better fallback
  tzEnabled: true,        // spoof Date/Intl timezone to match exit IP
  langEnabled: true,      // spoof navigator.language / Intl locale + Accept-Language header
  fontEnabled: true,      // mask Chinese regional fonts for non-Chinese exit profiles
  webrtcEnabled: true,    // prevent WebRTC non-proxied UDP IP leaks via Chrome privacy API
};

const ALARM = 'refresh';
const AL_RULE_ID = 9001; // dynamic declarativeNetRequest rule id for Accept-Language
const REFRESH_HARD_TIMEOUT_MS = 14000;
const STALE_REFRESH_MS = 20000;

const AL_RESOURCE_TYPES = [
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'media',
  'websocket',
  'webtransport',
  'other',
];

let activeRefreshId = 0;
let activeRefreshCtrl = null;

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

async function patchState(patch) {
  const { state } = await chrome.storage.local.get('state');
  await chrome.storage.local.set({ state: { ...(state || {}), ...patch } });
}

/**
 * Push / clear the dynamic Accept-Language rule.
 * Controlled solely by settings.langEnabled (independent of location spoof).
 */
async function syncHeaderRule(settings, override) {
  if (!chrome.declarativeNetRequest) return;
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [AL_RULE_ID],
    });
    if (!(settings && settings.langEnabled)) return;
    const al = override && override.acceptLanguage;
    if (!al) return;
    await chrome.declarativeNetRequest.updateDynamicRules({
      addRules: [{
        id: AL_RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'accept-language', operation: 'set', value: al },
          ],
        },
        condition: {
          urlFilter: '*',
          resourceTypes: AL_RESOURCE_TYPES,
        },
      }],
    });
  } catch (_) { /* DNR may be unavailable on some builds; fail soft */ }
}

/**
 * Prevent WebRTC from bypassing the proxy over non-proxied UDP using Chrome's
 * native privacy API (zero JS prototype tampering).
 */
async function syncWebRtcPolicy(settings) {
  const policy = chrome.privacy && chrome.privacy.network && chrome.privacy.network.webRTCIPHandlingPolicy;
  if (!policy) return;
  try {
    if (settings && settings.webrtcEnabled !== false) {
      await policy.set({ value: 'disable_non_proxied_udp' });
    } else {
      await policy.clear({});
    }
  } catch (_) { /* fail soft if another extension controls the policy */ }
}

/**
 * If Chrome terminated the service worker during an earlier refresh, storage
 * may still say status === 'refreshing' even though no refresh is running.
 * Recover cleanly so the popup never gets permanently stuck on "Updating…".
 */
async function healStaleRefreshingState() {
  const { state } = await chrome.storage.local.get('state');
  if (!state || state.status !== 'refreshing') return;
  const age = Date.now() - (state.refreshStartedAt || state.lastUpdated || 0);
  if (!activeRefreshCtrl || age > STALE_REFRESH_MS) {
    if (activeRefreshCtrl) {
      try { activeRefreshCtrl.abort(); } catch (_) {}
      activeRefreshCtrl = null;
    }
    await patchState({
      status: state.ip ? 'ok' : 'error',
      lastError: state.ip ? null : 'Previous refresh timed out. Click Refresh to retry.',
    });
  }
}

function cancelActiveRefresh() {
  if (activeRefreshCtrl) {
    try { activeRefreshCtrl.abort(); } catch (_) {}
    activeRefreshCtrl = null;
  }
}

function buildOverride(settings, pick, timezone, loc, ts) {
  return {
    lat: pick.lat,
    lon: pick.lon,
    acc: settings.accuracyM,
    source: pick.source,
    road: pick.road || null,
    enabled: settings.enabled,
    ts,
    timezone,
    tzEnabled: settings.tzEnabled,
    langEnabled: settings.langEnabled,
    fontEnabled: settings.fontEnabled,
    locale: loc ? loc.language : null,
    languages: loc ? loc.languages : null,
    acceptLanguage: loc ? loc.acceptLanguage : null,
  };
}

function buildState(status, ip, timezone, loc, pick, addr, ts, startedAt) {
  return {
    status,
    ip: ip.ip,
    ipCity: ip.city,
    ipRegion: ip.region,
    ipCountry: ip.country,
    ipCountryCode: ip.countryCode,
    ipLat: ip.lat,
    ipLon: ip.lon,
    isp: ip.isp,
    provider: ip.provider,
    ipTimezone: timezone,
    ipLocale: loc ? loc.language : null,
    overrideLat: pick.lat,
    overrideLon: pick.lon,
    overrideSource: pick.source,
    overrideRoad: pick.road || null,
    overrideAddress: addr ? addr.text : '',
    lastUpdated: ts,
    refreshStartedAt: startedAt,
    lastError: null,
  };
}

async function refresh() {
  cancelActiveRefresh();
  const myId = ++activeRefreshId;
  const ctrl = new AbortController();
  activeRefreshCtrl = ctrl;
  const startedAt = Date.now();
  const hardTimer = setTimeout(() => ctrl.abort(), REFRESH_HARD_TIMEOUT_MS);

  let phase1Committed = false;
  let interimPick = null;
  let ip = null;
  let timezone = null;
  let loc = null;

  try {
    await patchState({ status: 'refreshing', refreshStartedAt: startedAt, lastError: null });
    const s = await getSettings();

    // Phase 1: fast concurrent exit-IP detection (with cache bypass & full-body timeout).
    ip = await IPLoc.getIPLocation(s.ipToken, { signal: ctrl.signal, timeoutMs: 5000 });
    if (myId !== activeRefreshId) return;
    if (!ip || ip.lat == null) throw new Error('All IP geolocation providers failed.');

    timezone = ip.timezone || null;
    loc = Locale.localeFor(ip.countryCode, timezone);
    const jitter = GeoUtil.jitterCoord(ip.lat, ip.lon, 400, 1800);
    interimPick = { lat: jitter.lat, lon: jitter.lon, source: 'jitter', road: null };

    // Commit Phase 1 immediately so timezone, language, Accept-Language, font
    // mask, and a valid nearby coordinate take effect in < 1-2s even if Overpass
    // is slow or blocked on the current proxy node.
    const latestAfterIp = await getSettings();
    const t1 = Date.now();
    const interimOverride = buildOverride(latestAfterIp, interimPick, timezone, loc, t1);
    const interimState = buildState('refreshing', ip, timezone, loc, interimPick, null, t1, startedAt);
    await chrome.storage.local.set({ override: interimOverride, state: interimState });
    await syncHeaderRule(latestAfterIp, interimOverride);
    phase1Committed = true;

    // Phase 2: race Overpass mirrors for a residential street (bounded 5s), then
    // best-effort reverse geocode for display (bounded 3.5s).
    const pick = await GeoUtil.chooseResidential(ip.lat, ip.lon, {
      radius: 2500,
      limit: 150,
      timeoutMs: 5000,
      signal: ctrl.signal,
    });
    if (myId !== activeRefreshId) return;

    const finalPick = (pick && pick.source === 'overpass') ? pick : interimPick;
    const addr = await IPLoc.getDisplayAddress(finalPick.lat, finalPick.lon, {
      timeoutMs: 3500,
      signal: ctrl.signal,
    });
    if (myId !== activeRefreshId) return;

    const latestFinal = await getSettings();
    const t2 = Date.now();
    const finalOverride = buildOverride(latestFinal, finalPick, timezone, loc, t2);
    const finalState = buildState('ok', ip, timezone, loc, finalPick, addr, t2, startedAt);
    await chrome.storage.local.set({ override: finalOverride, state: finalState });
    await syncHeaderRule(latestFinal, finalOverride);
  } catch (e) {
    if (myId !== activeRefreshId) return;
    if (phase1Committed && ip && interimPick) {
      // Phase 1 already updated IP, timezone, locale, header rule, and jitter coord.
      // Finalize cleanly instead of leaving an error or stuck refreshing state.
      const latest = await getSettings();
      const now = Date.now();
      const fallbackOverride = buildOverride(latest, interimPick, timezone, loc, now);
      const fallbackState = buildState('ok', ip, timezone, loc, interimPick, null, now, startedAt);
      await chrome.storage.local.set({ override: fallbackOverride, state: fallbackState });
      await syncHeaderRule(latest, fallbackOverride);
    } else {
      await patchState({
        status: 'error',
        lastError: String((e && e.message) || e),
        lastUpdated: Date.now(),
      });
    }
  } finally {
    clearTimeout(hardTimer);
    if (activeRefreshCtrl === ctrl) activeRefreshCtrl = null;
  }
}

async function ensureAlarm() {
  const s = await getSettings();
  await chrome.alarms.clear(ALARM);
  chrome.alarms.create(ALARM, { periodInMinutes: Math.max(1, s.refreshMinutes) });
}

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  const effective = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  if (!settings) await chrome.storage.local.set({ settings: effective });
  await syncWebRtcPolicy(effective);
  await ensureAlarm();
  await refresh();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarm();
  await healStaleRefreshingState();
  const { state, override, settings } = await chrome.storage.local.get(['state', 'override', 'settings']);
  const effective = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  await syncHeaderRule(effective, override);
  await syncWebRtcPolicy(effective);
  const s = await getSettings();
  const age = state && state.lastUpdated ? Date.now() - state.lastUpdated : Infinity;
  if (!state || age > s.refreshMinutes * 60000) await refresh();
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) refresh();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg && msg.type === 'REFRESH') {
      // Launch/restart refresh asynchronously (aborting any stuck refresh) so
      // the message channel never times out while popup tracks live progress
      // via chrome.storage.onChanged.
      const p = refresh();
      // Give refresh a brief tick to write "refreshing" state before replying.
      await Promise.race([p, new Promise((r) => setTimeout(r, 80))]);
    } else if (msg && msg.type === 'SET_SETTINGS') {
      const next = await saveSettings(msg.patch || {});
      const { override } = await chrome.storage.local.get('override');
      if (override) {
        override.enabled = next.enabled;
        override.acc = next.accuracyM;
        override.tzEnabled = next.tzEnabled;
        override.langEnabled = next.langEnabled;
        override.fontEnabled = next.fontEnabled;
        await chrome.storage.local.set({ override });
      }
      await syncHeaderRule(next, override);
      await syncWebRtcPolicy(next);
      if (msg.patch && 'refreshMinutes' in msg.patch) await ensureAlarm();
    } else {
      await healStaleRefreshingState();
    }
    const { state, override, settings } = await chrome.storage.local.get(['state', 'override', 'settings']);
    sendResponse({ state, override, settings: { ...DEFAULT_SETTINGS, ...(settings || {}) } });
  })().catch((e) => {
    sendResponse({ error: String((e && e.message) || e) });
  });
  return true;
});
