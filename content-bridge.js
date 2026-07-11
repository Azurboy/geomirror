/* GeoMirror — isolated-world bridge.
 *
 * Runs in the isolated world (has extension API access) at document_start. It reads
 * the chosen override from storage and publishes it onto <html data-geomirror>,
 * where the MAIN-world injector can read it. MAIN-world scripts cannot access
 * extension storage, so this bridge is the only way to pass the coordinate across.
 *
 * It now also publishes timezone + locale fields so the injector can spoof the
 * Date timezone offset and navigator.language / Intl locale, not just coords.
 *
 * It re-publishes on storage changes, so open pages pick up refreshes and
 * enable/disable toggles live.
 */
(function () {
  const ext = globalThis.browser || globalThis.chrome;
  const root = document.documentElement;
  if (!root) return;

  async function publish() {
    try {
      const data = await ext.storage.local.get(['override', 'settings']);
      const s = data.settings || {};
      const o = data.override;
      const enabled = s.enabled !== false;
      const payload = {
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
      root.setAttribute('data-geomirror', JSON.stringify(payload));
    } catch (_) { /* storage can be transiently unavailable during startup */ }
  }

  publish();
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.override || changes.settings)) publish();
  });
})();
