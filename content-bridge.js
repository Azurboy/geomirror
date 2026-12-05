/* GeoMirror — isolated-world stealth bridge.
 *
 * Runs in the isolated world (has chrome.* access) at document_start.
 * Instead of leaving a detectable attribute on <html data-geomirror>, it hands
 * a private MessageChannel port to the MAIN-world injector during document_start
 * (swallowed by the injector's capture listener via stopImmediatePropagation),
 * then streams initial and live storage updates exclusively over that port.
 */
(function () {
  'use strict';

  const CHANNEL_KEY = '__env_sync_ch_9a3f__';
  const PING_EVENT = '__env_sync_ping_9a3f__';

  let port = null;
  let lastPayload = null;

  function buildPayload(data) {
    const s = (data && data.settings) || {};
    const o = data && data.override;
    const enabled = s.enabled !== false;
    return {
      enabled,
      lat: o ? o.lat : null,
      lon: o ? o.lon : null,
      acc: o ? o.acc : (s.accuracyM || 30),
      ts: o ? o.ts : 0,
      timezone: o ? o.timezone : null,
      tzEnabled: s.tzEnabled !== false,
      langEnabled: s.langEnabled !== false,
      fontEnabled: s.fontEnabled !== false,
      locale: o ? o.locale : null,
      languages: o ? o.languages : null,
    };
  }

  function deliver(payload) {
    if (!payload) return;
    if (port) {
      try {
        port.postMessage(payload);
        return;
      } catch (_) {
        port = null;
      }
    }
    try {
      window.postMessage({ [CHANNEL_KEY]: 2, payload }, '*');
    } catch (_) {}
  }

  function connect() {
    if (typeof MessageChannel === 'function') {
      try {
        if (port) {
          try { port.close(); } catch (_) {}
        }
        const mc = new MessageChannel();
        port = mc.port1;
        window.postMessage({ [CHANNEL_KEY]: 1 }, '*', [mc.port2]);
        if (lastPayload) deliver(lastPayload);
        return;
      } catch (_) {
        port = null;
      }
    }
    if (lastPayload) deliver(lastPayload);
  }

  function publish() {
    chrome.storage.local.get(['override', 'settings'], (data) => {
      lastPayload = buildPayload(data);
      deliver(lastPayload);
    });
  }

  // Handshake: if the MAIN-world injector started after us, it dispatches
  // PING_EVENT on document so we immediately open a fresh MessageChannel.
  try {
    document.addEventListener(
      PING_EVENT,
      (ev) => {
        try { ev.stopImmediatePropagation(); } catch (_) {}
        connect();
        if (!lastPayload) publish();
      },
      true
    );
  } catch (_) {}

  connect();
  publish();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.override || changes.settings)) publish();
  });
})();
