/* GeoMirror — IP geolocation & reverse-geocoding providers.
 *
 * Multi-provider chain with graceful fallback, so the extension keeps working
 * even when one provider rate-limits or is blocked by a particular proxy node.
 * Requests follow Chrome's network path for each API endpoint. With a
 * full-tunnel proxy this is the visible exit IP; dual-stack split routing can
 * legitimately produce different IPv4 and IPv6 observations.
 *
 * Each parse() now also surfaces `timezone` (an IANA name like "Asia/Tokyo")
 * when the provider returns one. We never throw it away: timezone + language
 * spoofing read it downstream, and it costs zero extra requests.
 */
(function () {
  'use strict';
  const root = (typeof self !== 'undefined') ? self
             : (typeof global !== 'undefined') ? global : this;

  function fetchWithTimeout(url, opts = {}, ms = 9000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, { ...opts, signal: ctrl.signal })
      .finally(() => clearTimeout(timer));
  }

  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

  const IP_FAMILIES = ['auto', 'ipv4', 'ipv6'];
  const IP_FAMILY_PROBES = [
    { family: 'ipv4', name: 'ipify-v4', url: 'https://api.ipify.org?format=json' },
    { family: 'ipv6', name: 'ipify-v6', url: 'https://api6.ipify.org?format=json' },
  ];

  function ipFamily(value) {
    const ip = String(value || '').trim();
    if (/^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(ip)) return 'ipv4';
    if (!/^[0-9a-f:]+$/i.test(ip)) return null;
    const groups = ip.split('::');
    if (groups.length > 2) return null;
    const segments = ip.split(':').filter(Boolean);
    if (segments.some((segment) => segment.length > 4)) return null;
    if ((groups.length === 2 && segments.length < 8) || (groups.length === 1 && segments.length === 8)) return 'ipv6';
    return null;
  }

  function normalizeIPFamily(value) {
    const family = String(value || '').toLowerCase();
    return IP_FAMILIES.includes(family) ? family : 'auto';
  }

  function selectFamilyProfile(profiles, family) {
    return profiles.find((profile) => profile.family === family) || null;
  }

  // Coerce whatever a provider gives us into an IANA timezone id string, or null.
  // ipwho.is:  d.timezone.id  (e.g. "Asia/Tokyo")
  // ipinfo.io: d.timezone     (e.g. "Asia/Tokyo")
  // ipapi.co:  d.timezone     (e.g. "Asia/Tokyo")
  const tz = (v) => {
    if (!v) return null;
    if (typeof v === 'string') return /^[A-Za-z_/.+-]+$/.test(v) ? v : null;
    if (typeof v === 'object') {
      const id = v.id || v.name || v.timeZone;
      if (typeof id === 'string') return id;
    }
    return null;
  };

  // Each provider: name, url(token), parse(json) -> normalized {ip,city,region,
  // country, countryCode, lat, lon, isp, timezone}. Order matters — most
  // reliable first.
  const IP_PROVIDERS = [
    {
      name: 'reallyfreegeoip',
      url: () => 'https://reallyfreegeoip.org/json/',
      parse: (d) => ({
        ip: d.ip, city: d.city, region: d.region_name, country: d.country_name,
        countryCode: d.country_code, lat: num(d.latitude), lon: num(d.longitude),
        isp: null, timezone: null,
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
      name: 'ipapi.co',
      url: () => 'https://ipapi.co/json/',
      parse: (d) => ({
        ip: d.ip, city: d.city, region: d.region, country: d.country_name,
        countryCode: d.country_code, lat: num(d.latitude), lon: num(d.longitude),
        isp: d.org || null, timezone: tz(d.timezone),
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
  ];

  /**
   * Try providers in order. Prefer a usable result that also contains an IANA
   * timezone; keep the first location-only response as a last-resort fallback.
   *
   * reallyfreegeoip is intentionally first for availability, but it never
   * returns timezone. Returning it immediately used to make every successful
   * refresh store `timezone: null`, silently disabling timezone spoofing.
   */
  async function getProviderLocation(token) {
    let locationFallback = null;
    for (const p of IP_PROVIDERS) {
      try {
        const res = await fetchWithTimeout(p.url(token), { headers: { Accept: 'application/json' } });
        if (!res.ok) continue;
        const d = await res.json();
        if (!d || d.success === false) continue; // ipwho.is error flag
        const norm = p.parse(d);
        if (norm.ip && norm.lat != null && norm.lon != null) {
          const candidate = { ...norm, provider: p.name };
          if (candidate.timezone) return candidate;
          if (!locationFallback) locationFallback = candidate;
        }
      } catch (_) { /* next provider */ }
    }
    return locationFallback;
  }

  async function getFamilyProfile(probe) {
    const res = await fetchWithTimeout(probe.url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const detected = await res.json();
    const ip = detected && detected.ip;
    if (ipFamily(ip) !== probe.family) return null;

    // ipwho.is accepts both IPv4 and IPv6 literals in the path, letting us
    // geolocate the exact address observed by the family-specific probe.
    const lookup = IP_PROVIDERS.find((provider) => provider.name === 'ipwho.is');
    const locationRes = await fetchWithTimeout(
      `https://ipwho.is/${ip}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!locationRes.ok) return null;
    const data = await locationRes.json();
    if (!data || data.success === false) return null;
    const norm = lookup.parse(data);
    if (!norm.ip || norm.lat == null || norm.lon == null) return null;
    return { ...norm, provider: lookup.name, family: probe.family, detectedBy: probe.name };
  }

  async function getFamilyProfiles() {
    const results = await Promise.all(IP_FAMILY_PROBES.map(async (probe) => {
      try {
        return await getFamilyProfile(probe);
      } catch (_) {
        return null;
      }
    }));
    return results.filter(Boolean);
  }

  /**
   * Detect both address families for diagnostics. In auto mode we retain the
   * original provider-chain behavior; a forced family always uses the matching
   * family-only probe and never falls back to the other family.
   */
  async function getIPLocation(token, requestedFamily = 'auto') {
    const family = normalizeIPFamily(requestedFamily);
    const profilesPromise = getFamilyProfiles();

    if (family !== 'auto') {
      const profiles = await profilesPromise;
      const selected = selectFamilyProfile(profiles, family);
      if (!selected) {
        throw new Error(`The selected ${family.toUpperCase()} exit could not be detected through the current network path.`);
      }
      return { ...selected, requestedFamily: family, observations: profiles };
    }

    const [profile, observations] = await Promise.all([getProviderLocation(token), profilesPromise]);
    if (!profile) return null;
    return {
      ...profile,
      family: ipFamily(profile.ip),
      requestedFamily: family,
      observations,
    };
  }

  /** Best-effort reverse geocode for display only (free, no key, CORS-enabled). */
  async function getDisplayAddress(lat, lon) {
    try {
      const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
      const res = await fetchWithTimeout(url, {}, 9000);
      if (!res.ok) return null;
      const d = await res.json();
      const parts = [d.locality, d.city, d.principalSubdivision, d.countryName].filter(Boolean);
      return {
        text: [...new Set(parts)].join(', '),
        city: d.city || d.locality || null,
        region: d.principalSubdivision || null,
        country: d.countryName || null,
        postcode: d.postcode || null,
      };
    } catch (_) {
      return null;
    }
  }

  const IPLoc = {
    getIPLocation,
    getDisplayAddress,
    IP_PROVIDERS,
    IP_FAMILY_PROBES,
    ipFamily,
    normalizeIPFamily,
    selectFamilyProfile,
    fetchWithTimeout,
  };
  root.IPLoc = IPLoc;
  if (typeof module !== 'undefined' && module.exports) module.exports = IPLoc;
})();
