/* GeoMirror — IP geolocation & reverse-geocoding providers.
 *
 * Multi-provider chain with concurrent preferred lookups, full-body timeout
 * protection, cache bypass (so proxy/IP switches never return stale HTTP cache),
 * and abort propagation so a new refresh cancels any stalled in-flight request.
 *
 * Each parse() surfaces `timezone` (an IANA name like "Asia/Tokyo") when the
 * provider returns one.
 */
(function () {
  'use strict';
  const root = (typeof self !== 'undefined') ? self
             : (typeof global !== 'undefined') ? global : this;

  function linkAbort(parentSignal, ms) {
    const ctrl = new AbortController();
    let timer = null;
    const onParentAbort = () => ctrl.abort();
    if (parentSignal) {
      if (parentSignal.aborted) {
        ctrl.abort();
      } else {
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
    }
    if (ms > 0) {
      timer = setTimeout(() => ctrl.abort(), ms);
    }
    function cleanup() {
      if (timer != null) { clearTimeout(timer); timer = null; }
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    }
    return { signal: ctrl.signal, ctrl, cleanup };
  }

  function fetchWithTimeout(url, opts = {}, ms = 5000, parentSignal = null) {
    const linked = linkAbort(parentSignal, ms);
    return fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      ...opts,
      signal: linked.signal,
    }).finally(linked.cleanup);
  }

  /**
   * Fetch and parse JSON while keeping the timeout + abort signal active across
   * BOTH response headers and body streaming (prevents permanent hangs when a
   * proxy disconnects mid-response).
   */
  async function fetchJsonWithTimeout(url, opts = {}, ms = 5000, parentSignal = null) {
    const linked = linkAbort(parentSignal, ms);
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        credentials: 'omit',
        ...opts,
        signal: linked.signal,
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    } finally {
      linked.cleanup();
    }
  }

  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

  // Coerce whatever a provider gives us into an IANA timezone id string, or null.
  // ipwho.is:  d.timezone.id  (e.g. "Asia/Tokyo")
  // ipinfo.io: d.timezone     (e.g. "Asia/Tokyo")
  // ipapi.co:  d.timezone     (e.g. "Asia/Tokyo")
  const tz = (v) => {
    if (!v) return null;
    if (typeof v === 'string') return /^[A-Za-z_/.+-]+$/.test(v) ? v : null;
    if (typeof v === 'object') {
      const id = v.id || v.name || v.timeZone;
      if (typeof id === 'string') return /^[A-Za-z_/.+-]+$/.test(id) ? id : null;
    }
    return null;
  };

  // Each provider: name, url(token), parse(json) -> normalized {ip,city,region,
  // country, countryCode, lat, lon, isp, timezone}. Order matters — most
  // reliable first, location-only fallback last.
  const IP_PROVIDERS = [
    {
      name: 'ipapi.co',
      url: () => 'https://ipapi.co/json/',
      parse: (d) => ({
        ip: d.ip, city: d.city, region: d.region, country: d.country_name,
        countryCode: d.country_code, lat: num(d.latitude), lon: num(d.longitude),
        isp: d.org || null, timezone: tz(d.timezone),
      }),
    },
    {
      name: 'ipwho.is',
      url: () => 'https://ipwho.is/',
      parse: (d) => ({
        ip: d.ip, city: d.city, region: d.region, country: d.country,
        countryCode: d.country_code, lat: num(d.latitude), lon: num(d.longitude),
        isp: (d.connection && d.connection.isp) || null,
        timezone: tz(d.timezone && d.timezone.id ? d.timezone.id : d.timezone),
      }),
    },
    {
      name: 'ipinfo.io',
      url: (token) => 'https://ipinfo.io/json' + (token ? ('?token=' + encodeURIComponent(token)) : ''),
      parse: (d) => {
        let lat = null, lon = null;
        if (typeof d.loc === 'string') {
          const [a, b] = d.loc.split(',');
          lat = num(a); lon = num(b);
        }
        return {
          ip: d.ip, city: d.city, region: d.region, country: d.country,
          countryCode: d.country, lat, lon, isp: d.org || null,
          timezone: tz(d.timezone),
        };
      },
    },
    {
      // Keep this location-only source last: its database can disagree with
      // fresher providers for the same exit IP.
      name: 'reallyfreegeoip',
      locationOnly: true,
      url: () => 'https://reallyfreegeoip.org/json/',
      parse: (d) => ({
        ip: d.ip, city: d.city, region: d.region_name, country: d.country_name,
        countryCode: d.country_code, lat: num(d.latitude), lon: num(d.longitude),
        isp: null, timezone: null,
      }),
    },
  ];

  async function queryProvider(p, token, timeoutMs, signal) {
    const d = await fetchJsonWithTimeout(
      p.url(token),
      { headers: { Accept: 'application/json' } },
      timeoutMs,
      signal
    );
    if (!d || d.success === false || d.error) return null;
    const norm = p.parse(d);
    if (norm.ip && norm.lat != null && norm.lon != null) {
      return { ...norm, provider: p.name };
    }
    return null;
  }

  /**
   * Race preferred timezone-capable providers concurrently so a single blocked,
   * rate-limited, or stalled provider never delays proxy switching. The first
   * valid result with an IANA timezone wins and cancels the remaining requests.
   * Only if every preferred provider fails (or lacks timezone) do we fall back
   * to a location-only candidate or reallyfreegeoip.
   */
  async function getIPLocation(token, opts = {}) {
    const timeoutMs = opts.timeoutMs || 5000;
    const parentSignal = opts.signal || null;
    const preferred = IP_PROVIDERS.filter((p) => !p.locationOnly);
    const fallbacks = IP_PROVIDERS.filter((p) => p.locationOnly);

    const raceLink = linkAbort(parentSignal, 0);
    let locationFallback = null;

    const preferredWinner = await new Promise((resolve) => {
      if (!preferred.length || raceLink.signal.aborted) {
        resolve(null);
        return;
      }
      let settled = false;
      let remaining = preferred.length;

      preferred.forEach((p) => {
        queryProvider(p, token, timeoutMs, raceLink.signal)
          .then((candidate) => {
            if (settled) return;
            if (candidate && candidate.timezone) {
              settled = true;
              raceLink.ctrl.abort();
              resolve(candidate);
              return;
            }
            if (candidate && !locationFallback) {
              locationFallback = candidate;
            }
          })
          .catch(() => {})
          .finally(() => {
            remaining -= 1;
            if (!settled && remaining === 0) {
              settled = true;
              resolve(null);
            }
          });
      });
    });

    raceLink.cleanup();
    if (preferredWinner) return preferredWinner;
    if (locationFallback) return locationFallback;
    if (parentSignal && parentSignal.aborted) return null;

    for (const p of fallbacks) {
      if (parentSignal && parentSignal.aborted) return null;
      const candidate = await queryProvider(p, token, Math.min(timeoutMs, 4000), parentSignal);
      if (candidate) return candidate;
    }
    return null;
  }

  /** Best-effort reverse geocode for display only (free, no key, CORS-enabled). */
  async function getDisplayAddress(lat, lon, opts = {}) {
    const timeoutMs = opts.timeoutMs || 3500;
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
    const d = await fetchJsonWithTimeout(url, {}, timeoutMs, opts.signal || null);
    if (!d) return null;
    const parts = [d.locality, d.city, d.principalSubdivision, d.countryName].filter(Boolean);
    return {
      text: [...new Set(parts)].join(', '),
      city: d.city || d.locality || null,
      region: d.principalSubdivision || null,
      country: d.countryName || null,
      postcode: d.postcode || null,
    };
  }

  const IPLoc = {
    getIPLocation,
    getDisplayAddress,
    IP_PROVIDERS,
    fetchWithTimeout,
    fetchJsonWithTimeout,
  };
  root.IPLoc = IPLoc;
  if (typeof module !== 'undefined' && module.exports) module.exports = IPLoc;
})();
