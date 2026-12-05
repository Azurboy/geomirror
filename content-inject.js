/* GeoMirror — MAIN-world stealth injector.
 *
 * Runs in the page's main world at document_start, before any page scripts.
 * Key hardening & consistency features:
 *  - Zero persistent window globals (consumes and deletes ephemeral handoffs).
 *  - Zero persistent DOM attributes (uses capture-phase MessageChannel handshake).
 *  - Shared WeakMap-backed Function.prototype.toString nativization across both
 *    the main window and dynamically created same-origin/about:blank iframes.
 *  - Synchronous iframe realm patching via HTMLIFrameElement.prototype
 *    contentWindow / contentDocument hooks (blocks iframe-based Intl, Date,
 *    navigator, font, and cross-realm Function.prototype.toString leaks).
 *  - Prototype-level patching for Navigator, Geolocation, Permissions,
 *    PermissionStatus, Date, Intl, Canvas, CSSStyleDeclaration, CSSStyleSheet,
 *    FontFaceSet (check + load), and queryLocalFonts.
 *  - Full Date timezone consistency (getTimezoneOffset, toString, toDateString,
 *    toTimeString, toLocale*String, local getters/setters, and Date constructor).
 *  - Transparent readback restoration for masked font families so probing
 *    `ctx.font` / `style.fontFamily` never reveals a placeholder token.
 */
(function () {
  'use strict';

  const CHANNEL_KEY = '__env_sync_ch_9a3f__';
  const PING_EVENT = '__env_sync_ping_9a3f__';

  // Consume and immediately erase ephemeral module handoffs before any page
  // script can execute or enumerate `window`.
  const TZ = window.__tz_handoff_v1__ || null;
  const Fonts = window.__fm_handoff_v1__ || null;
  try { delete window.__tz_handoff_v1__; } catch (_) {}
  try { delete window.__fm_handoff_v1__; } catch (_) {}

  // Shared across the main window and every patched same-origin iframe realm.
  const nativeStrings = new WeakMap();
  const patchedRealms = new WeakSet();
  const rawFontRestore = new WeakMap();

  function nativize(fn, name, length) {
    if (typeof fn !== 'function') return fn;
    try {
      Object.defineProperty(fn, 'name', {
        value: name,
        writable: false,
        enumerable: false,
        configurable: true,
      });
    } catch (_) {}
    if (typeof length === 'number') {
      try {
        Object.defineProperty(fn, 'length', {
          value: length,
          writable: false,
          enumerable: false,
          configurable: true,
        });
      } catch (_) {}
    }
    nativeStrings.set(fn, `function ${name}() { [native code] }`);
    return fn;
  }

  // ---------------------------------------------------------------------------
  // Profile state & neutral synchronous bootstrap
  // ---------------------------------------------------------------------------
  const BOOTSTRAP_PROFILE = {
    enabled: true,
    timezone: 'Etc/UTC',
    tzEnabled: true,
    locale: 'en-US',
    languages: ['en-US', 'en'],
    langEnabled: true,
    fontEnabled: true,
  };

  let cache = { ...BOOTSTRAP_PROFILE };
  let readyResolve = null;
  const ready = new Promise((r) => { readyResolve = r; });

  function mergeProfile(base, next) {
    const merged = { ...base, ...next };
    // Never expose the host timezone when a location-only provider omits it.
    if (merged.tzEnabled && !merged.timezone) {
      merged.timezone = (base && base.timezone) || BOOTSTRAP_PROFILE.timezone;
    }
    return merged;
  }

  function tzActive() {
    return !!(TZ && cache && cache.tzEnabled && cache.timezone);
  }

  function langActive() {
    return !!(cache && cache.langEnabled && cache.locale);
  }

  function isGeoDisabled() {
    return !cache || cache.enabled === false;
  }

  function fontMaskActive() {
    return !!(
      Fonts &&
      cache &&
      cache.fontEnabled !== false &&
      !Fonts.isChineseProfile(cache.locale, cache.timezone)
    );
  }

  const watchHandlers = {};
  let watchCounter = 0;
  let bridgePort = null;

  function applyPayload(next) {
    if (!next || typeof next !== 'object') return;
    if (next.lat != null && next.lon != null) {
      cache = mergeProfile(BOOTSTRAP_PROFILE, next);
      if (readyResolve) { readyResolve(); readyResolve = null; }
    } else {
      cache = mergeProfile(cache, next);
      if (cache && (cache.tzEnabled || cache.langEnabled) && readyResolve) {
        readyResolve(); readyResolve = null;
      }
    }
    Object.keys(watchHandlers).forEach((id) => {
      const entry = watchHandlers[id];
      if (entry && entry.kind === 'fake') {
        try { entry.cb(); } catch (_) {}
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Stealth MessageChannel bridge (zero DOM attributes)
  // ---------------------------------------------------------------------------
  try {
    if (typeof window.addEventListener === 'function') {
      window.addEventListener(
        'message',
        (ev) => {
          if (!ev || ev.source !== window || !ev.data || typeof ev.data !== 'object') return;
          const tag = ev.data[CHANNEL_KEY];
          if (!tag) return;
          try { ev.stopImmediatePropagation(); } catch (_) {}
          try { ev.stopPropagation(); } catch (_) {}
          if (tag === 1 && ev.ports && ev.ports[0]) {
            if (bridgePort) {
              try { bridgePort.close(); } catch (_) {}
            }
            bridgePort = ev.ports[0];
            bridgePort.onmessage = (m) => {
              if (m && m.data) applyPayload(m.data);
            };
          } else if (tag === 2 && ev.data.payload) {
            applyPayload(ev.data.payload);
          }
        },
        true
      );
    }
  } catch (_) {}

  try {
    if (typeof document.dispatchEvent === 'function' && typeof Event === 'function') {
      document.dispatchEvent(new Event(PING_EVENT));
    }
  } catch (_) {}

  // ---------------------------------------------------------------------------
  // Realm installer (runs on main window + synchronously on same-origin iframes)
  // ---------------------------------------------------------------------------
  function extractFirstBlocked(str) {
    if (!Fonts || typeof str !== 'string') return null;
    const lower = str.toLowerCase();
    for (const fam of Fonts.BLOCKED_FONT_FAMILIES) {
      if (lower.includes(fam.toLowerCase())) return fam;
    }
    const m = str.match(/(?:^|[\s'",;:])(FZ[A-Za-z0-9_-]+|Founder[A-Za-z0-9 _-]+|WPS[A-Za-z0-9 _-]+)(?=$|[\s'",;:])/i);
    return m ? m[1] : null;
  }

  function patchRealm(win) {
    if (!win || typeof win !== 'object') return;
    try {
      if (patchedRealms.has(win)) return;
      // Probe cross-origin access early; throws SecurityError for cross-origin frames.
      const RealFn = win.Function;
      const RealDate = win.Date;
      if (!RealFn || !RealDate) return;
      patchedRealms.add(win);
    } catch (_) {
      return;
    }

    // 0. Function.prototype.toString backed by the shared WeakMap
    try {
      const FnProto = win.Function.prototype;
      const realFnToString = FnProto.toString;
      const wrappedFnToString = function toString() {
        if (typeof this === 'function' && nativeStrings.has(this)) {
          return nativeStrings.get(this);
        }
        return Reflect.apply(realFnToString, this, arguments);
      };
      nativize(wrappedFnToString, 'toString', 0);
      Object.defineProperty(FnProto, 'toString', {
        value: wrappedFnToString,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    } catch (_) {}

    const RealDate = win.Date;
    const RealDateProto = RealDate.prototype;
    const winNav = win.navigator;

    // 1. Geolocation & Permissions
    (function patchGeolocation() {
      let realGeo = null;
      try { realGeo = winNav && winNav.geolocation; } catch (_) {}
      const GeoProto = typeof win.Geolocation === 'function' ? win.Geolocation.prototype : null;
      const target = GeoProto || realGeo;
      if (!target) return;

      const realGetCur = typeof target.getCurrentPosition === 'function' ? target.getCurrentPosition : null;
      const realWatch = typeof target.watchPosition === 'function' ? target.watchPosition : null;
      const realClear = typeof target.clearWatch === 'function' ? target.clearWatch : null;

      function buildPosition() {
        const jitter = (Math.random() - 0.5) * 8;
        const coords = {
          latitude: cache.lat,
          longitude: cache.lon,
          accuracy: Math.max(1, (cache.acc || 30) + jitter),
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
        };
        const coordsToJSON = nativize(function toJSON() {
          return {
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracy: coords.accuracy,
            altitude: coords.altitude,
            altitudeAccuracy: coords.altitudeAccuracy,
            heading: coords.heading,
            speed: coords.speed,
          };
        }, 'toJSON', 0);
        Object.defineProperty(coords, 'toJSON', { value: coordsToJSON, enumerable: false, configurable: true });

        const pos = { coords, timestamp: RealDate.now() };
        const posToJSON = nativize(function toJSON() {
          return { coords: coords.toJSON(), timestamp: pos.timestamp };
        }, 'toJSON', 0);
        Object.defineProperty(pos, 'toJSON', { value: posToJSON, enumerable: false, configurable: true });
        return pos;
      }

      const wrappedGetCurrentPosition = nativize(function getCurrentPosition(success, error, options) {
        if (typeof success !== 'function') {
          throw new win.TypeError("Failed to execute 'getCurrentPosition' on 'Geolocation': 1 argument required");
        }
        if (isGeoDisabled() && realGetCur) {
          return Reflect.apply(realGetCur, this, arguments);
        }
        const selfRef = this;
        const callArgs = arguments;
        ready.then(() => {
          if (isGeoDisabled() && realGetCur) {
            try { Reflect.apply(realGetCur, selfRef, callArgs); } catch (_) {}
            return;
          }
          if (!cache || cache.lat == null) {
            if (typeof error === 'function') error({ code: 2, message: 'Position unavailable' });
            return;
          }
          success(buildPosition());
        });
      }, 'getCurrentPosition', 1);

      const wrappedWatchPosition = nativize(function watchPosition(success, error, options) {
        if (typeof success !== 'function') {
          throw new win.TypeError("Failed to execute 'watchPosition' on 'Geolocation': 1 argument required");
        }
        const id = ++watchCounter;
        if (isGeoDisabled() && realWatch) {
          const realId = Reflect.apply(realWatch, this, arguments);
          watchHandlers[id] = { kind: 'real', realId, selfRef: this };
          return id;
        }
        Reflect.apply(wrappedGetCurrentPosition, this, arguments);
        watchHandlers[id] = {
          kind: 'fake',
          cb: () => {
            if (!isGeoDisabled() && cache && cache.lat != null) success(buildPosition());
          },
        };
        return id;
      }, 'watchPosition', 1);

      const wrappedClearWatch = nativize(function clearWatch(id) {
        const entry = watchHandlers[id];
        delete watchHandlers[id];
        if (entry && entry.kind === 'real' && realClear) {
          try { Reflect.apply(realClear, entry.selfRef || this, [entry.realId]); } catch (_) {}
        } else if (!entry && realClear) {
          try { Reflect.apply(realClear, this, [id]); } catch (_) {}
        }
      }, 'clearWatch', 1);

      try {
        Object.defineProperty(target, 'getCurrentPosition', {
          value: wrappedGetCurrentPosition, writable: true, enumerable: true, configurable: true,
        });
        Object.defineProperty(target, 'watchPosition', {
          value: wrappedWatchPosition, writable: true, enumerable: true, configurable: true,
        });
        Object.defineProperty(target, 'clearWatch', {
          value: wrappedClearWatch, writable: true, enumerable: true, configurable: true,
        });
      } catch (_) {}
    })();

    (function patchPermissions() {
      const PermStatusProto = typeof win.PermissionStatus === 'function'
        ? win.PermissionStatus.prototype : null;
      if (PermStatusProto) {
        const stateDesc = Object.getOwnPropertyDescriptor(PermStatusProto, 'state');
        if (stateDesc && typeof stateDesc.get === 'function') {
          const realStateGet = stateDesc.get;
          const wrappedStateGet = nativize(function state() {
            try {
              if (!isGeoDisabled() && this && this.name === 'geolocation') {
                return 'granted';
              }
            } catch (_) {}
            return Reflect.apply(realStateGet, this, arguments);
          }, 'get state', 0);
          try {
            Object.defineProperty(PermStatusProto, 'state', {
              ...stateDesc,
              get: wrappedStateGet,
            });
            return;
          } catch (_) {}
        }
      }

      const PermProto = typeof win.Permissions === 'function' ? win.Permissions.prototype : null;
      const target = PermProto || (winNav && winNav.permissions);
      if (!target || typeof target.query !== 'function') return;
      const realQuery = target.query;
      const wrappedQuery = nativize(function query(desc) {
        if (!isGeoDisabled() && desc && desc.name === 'geolocation') {
          return Promise.resolve({ name: 'geolocation', state: 'granted', onchange: null });
        }
        return Reflect.apply(realQuery, this, arguments);
      }, 'query', 1);
      try {
        Object.defineProperty(target, 'query', {
          value: wrappedQuery, writable: true, enumerable: true, configurable: true,
        });
      } catch (_) {
        try { target.query = wrappedQuery; } catch (__) {}
      }
    })();

    // 2. Timezone & full Date consistency
    (function patchDate() {
      if (!TZ) return;

      const realGetTime = RealDateProto.getTime;
      const realSetTime = RealDateProto.setTime;
      const realTZO = RealDateProto.getTimezoneOffset;
      const realDateToString = RealDateProto.toString;
      const realToDateString = RealDateProto.toDateString;
      const realToTimeString = RealDateProto.toTimeString;
      const realToLocaleString = RealDateProto.toLocaleString;
      const realToLocaleDateString = RealDateProto.toLocaleDateString;
      const realToLocaleTimeString = RealDateProto.toLocaleTimeString;
      const realGetFullYear = RealDateProto.getFullYear;
      const realGetYear = RealDateProto.getYear;
      const realGetMonth = RealDateProto.getMonth;
      const realGetDate = RealDateProto.getDate;
      const realGetDay = RealDateProto.getDay;
      const realGetHours = RealDateProto.getHours;
      const realGetMinutes = RealDateProto.getMinutes;
      const realGetSeconds = RealDateProto.getSeconds;
      const realSetFullYear = RealDateProto.setFullYear;
      const realSetYear = RealDateProto.setYear;
      const realSetMonth = RealDateProto.setMonth;
      const realSetDate = RealDateProto.setDate;
      const realSetHours = RealDateProto.setHours;
      const realSetMinutes = RealDateProto.setMinutes;
      const realSetSeconds = RealDateProto.setSeconds;

      // Convert any cross-realm Date instance to a host-realm Date so TZ helpers
      // accept it cleanly without instanceof realm mismatches.
      function toHostDate(d) {
        try {
          const t = realGetTime.call(d);
          return Number.isFinite(t) ? new Date(t) : new Date(NaN);
        } catch (_) {
          return null;
        }
      }

      function defineProtoMethod(name, fn, len) {
        nativize(fn, name, len);
        try {
          Object.defineProperty(RealDateProto, name, {
            value: fn, writable: true, enumerable: false, configurable: true,
          });
        } catch (_) {}
      }

      defineProtoMethod('getTimezoneOffset', function getTimezoneOffset() {
        if (!tzActive()) return Reflect.apply(realTZO, this, arguments);
        const hd = toHostDate(this);
        if (!hd) return Reflect.apply(realTZO, this, arguments);
        return TZ.tzOffsetMinutes(cache.timezone, hd);
      }, 0);

      defineProtoMethod('toString', function toString() {
        if (!tzActive()) return Reflect.apply(realDateToString, this, arguments);
        const hd = toHostDate(this);
        if (!hd) return Reflect.apply(realDateToString, this, arguments);
        return TZ.formatDateToString(cache.timezone, hd);
      }, 0);

      defineProtoMethod('toDateString', function toDateString() {
        if (!tzActive()) return Reflect.apply(realToDateString, this, arguments);
        const hd = toHostDate(this);
        if (!hd) return Reflect.apply(realToDateString, this, arguments);
        return TZ.formatDateString(cache.timezone, hd);
      }, 0);

      defineProtoMethod('toTimeString', function toTimeString() {
        if (!tzActive()) return Reflect.apply(realToTimeString, this, arguments);
        const hd = toHostDate(this);
        if (!hd) return Reflect.apply(realToTimeString, this, arguments);
        return TZ.formatTimeString(cache.timezone, hd);
      }, 0);

      function wrapLocaleMethod(realMethod, name) {
        defineProtoMethod(name, function (locales, options) {
          if (!tzActive() && !langActive()) {
            return Reflect.apply(realMethod, this, arguments);
          }
          let locArg = locales;
          let optArg = options;
          if (locArg === undefined && langActive()) {
            locArg = cache.locale;
          }
          if (tzActive()) {
            const opts = (optArg && typeof optArg === 'object') ? Object.assign({}, optArg) : {};
            if (opts.timeZone === undefined) opts.timeZone = cache.timezone;
            optArg = opts;
          }
          return optArg === undefined
            ? Reflect.apply(realMethod, this, [locArg])
            : Reflect.apply(realMethod, this, [locArg, optArg]);
        }, 0);
      }

      wrapLocaleMethod(realToLocaleString, 'toLocaleString');
      wrapLocaleMethod(realToLocaleDateString, 'toLocaleDateString');
      wrapLocaleMethod(realToLocaleTimeString, 'toLocaleTimeString');

      function wrapWallGetter(realMethod, name, field, transform) {
        defineProtoMethod(name, function () {
          if (!tzActive()) return Reflect.apply(realMethod, this, arguments);
          const hd = toHostDate(this);
          if (!hd) return Reflect.apply(realMethod, this, arguments);
          const p = TZ.getWallParts(cache.timezone, hd);
          if (!p) return NaN;
          return transform ? transform(p[field]) : p[field];
        }, 0);
      }

      wrapWallGetter(realGetFullYear, 'getFullYear', 'year');
      if (realGetYear) wrapWallGetter(realGetYear, 'getYear', 'year', (y) => y - 1900);
      wrapWallGetter(realGetMonth, 'getMonth', 'month');
      wrapWallGetter(realGetDate, 'getDate', 'day');
      wrapWallGetter(realGetDay, 'getDay', 'weekday');
      wrapWallGetter(realGetHours, 'getHours', 'hours');
      wrapWallGetter(realGetMinutes, 'getMinutes', 'minutes');
      wrapWallGetter(realGetSeconds, 'getSeconds', 'seconds');

      function applyWallSet(dateObj, fallbackEpoch, updater) {
        const hd = toHostDate(dateObj);
        let p = hd ? TZ.getWallParts(cache.timezone, hd) : null;
        if (!p) {
          if (!fallbackEpoch) return NaN;
          p = { year: 1970, month: 0, day: 1, hours: 0, minutes: 0, seconds: 0, ms: 0 };
        }
        const next = updater(p);
        const utc = TZ.wallTimeToUtcMs(
          cache.timezone,
          next.year, next.month, next.day,
          next.hours, next.minutes, next.seconds, next.ms,
          false
        );
        return realSetTime.call(dateObj, utc);
      }

      defineProtoMethod('setFullYear', function setFullYear(year, month, day) {
        if (!tzActive()) return Reflect.apply(realSetFullYear, this, arguments);
        const argc = arguments.length;
        if (argc === 0) return realSetTime.call(this, NaN);
        return applyWallSet(this, true, (p) => ({
          ...p,
          year: Number(year),
          month: argc >= 2 ? Number(month) : p.month,
          day: argc >= 3 ? Number(day) : p.day,
        }));
      }, 3);

      if (realSetYear) {
        defineProtoMethod('setYear', function setYear(year) {
          if (!tzActive()) return Reflect.apply(realSetYear, this, arguments);
          const n = Number(year);
          if (!Number.isFinite(n)) return realSetTime.call(this, NaN);
          const y = (n >= 0 && n <= 99) ? (1900 + Math.trunc(n)) : Math.trunc(n);
          return applyWallSet(this, true, (p) => ({ ...p, year: y }));
        }, 1);
      }

      defineProtoMethod('setMonth', function setMonth(month, day) {
        if (!tzActive()) return Reflect.apply(realSetMonth, this, arguments);
        const argc = arguments.length;
        if (argc === 0) return realSetTime.call(this, NaN);
        return applyWallSet(this, false, (p) => ({
          ...p,
          month: Number(month),
          day: argc >= 2 ? Number(day) : p.day,
        }));
      }, 2);

      defineProtoMethod('setDate', function setDate(day) {
        if (!tzActive()) return Reflect.apply(realSetDate, this, arguments);
        if (arguments.length === 0) return realSetTime.call(this, NaN);
        return applyWallSet(this, false, (p) => ({ ...p, day: Number(day) }));
      }, 1);

      defineProtoMethod('setHours', function setHours(h, m, s, ms) {
        if (!tzActive()) return Reflect.apply(realSetHours, this, arguments);
        const argc = arguments.length;
        if (argc === 0) return realSetTime.call(this, NaN);
        return applyWallSet(this, false, (p) => ({
          ...p,
          hours: Number(h),
          minutes: argc >= 2 ? Number(m) : p.minutes,
          seconds: argc >= 3 ? Number(s) : p.seconds,
          ms: argc >= 4 ? Number(ms) : p.ms,
        }));
      }, 4);

      defineProtoMethod('setMinutes', function setMinutes(m, s, ms) {
        if (!tzActive()) return Reflect.apply(realSetMinutes, this, arguments);
        const argc = arguments.length;
        if (argc === 0) return realSetTime.call(this, NaN);
        return applyWallSet(this, false, (p) => ({
          ...p,
          minutes: Number(m),
          seconds: argc >= 2 ? Number(s) : p.seconds,
          ms: argc >= 3 ? Number(ms) : p.ms,
        }));
      }, 3);

      defineProtoMethod('setSeconds', function setSeconds(s, ms) {
        if (!tzActive()) return Reflect.apply(realSetSeconds, this, arguments);
        const argc = arguments.length;
        if (argc === 0) return realSetTime.call(this, NaN);
        return applyWallSet(this, false, (p) => ({
          ...p,
          seconds: Number(s),
          ms: argc >= 2 ? Number(ms) : p.ms,
        }));
      }, 2);

      try {
        const ProxiedDate = new Proxy(RealDate, {
          apply() {
            if (!tzActive()) return RealDate();
            return TZ.formatDateToString(cache.timezone, new Date());
          },
          construct(target, args, newTarget) {
            if (tzActive() && args.length >= 2) {
              const utc = TZ.wallTimeToUtcMs(
                cache.timezone,
                args[0], args[1], args[2], args[3], args[4], args[5], args[6],
                true
              );
              return Reflect.construct(target, [utc], newTarget);
            }
            return Reflect.construct(target, args, newTarget);
          },
        });
        nativeStrings.set(ProxiedDate, 'function Date() { [native code] }');
        Object.defineProperty(win, 'Date', {
          value: ProxiedDate,
          writable: true,
          enumerable: false,
          configurable: true,
        });
      } catch (_) {}
    })();

    // 3. Language & Intl constructors
    (function patchNavigatorLanguage() {
      if (!winNav) return;
      const NavProto = typeof win.Navigator === 'function' ? win.Navigator.prototype : null;
      const realLangDesc = NavProto ? Object.getOwnPropertyDescriptor(NavProto, 'language') : null;
      const realLanguage = winNav.language;
      const realLanguages = Array.from(winNav.languages || [realLanguage]);
      const target = (NavProto && realLangDesc) ? NavProto : winNav;

      const langGetter = nativize(function language() {
        return langActive() ? cache.locale : realLanguage;
      }, 'get language', 0);

      const langsGetter = nativize(function languages() {
        const list = langActive()
          ? ((cache.languages && cache.languages.length) ? cache.languages : [cache.locale])
          : realLanguages;
        return Object.freeze(list.slice());
      }, 'get languages', 0);

      try {
        Object.defineProperty(target, 'language', {
          configurable: true, enumerable: true, get: langGetter,
        });
      } catch (_) {}
      try {
        Object.defineProperty(target, 'languages', {
          configurable: true, enumerable: true, get: langsGetter,
        });
      } catch (_) {}
    })();

    (function patchIntl() {
      const WinIntl = win.Intl;
      if (!WinIntl) return;
      const RealIntlLocale = WinIntl.Locale;

      function isIntlLocaleObj(v) {
        return typeof RealIntlLocale === 'function' && v instanceof RealIntlLocale;
      }

      function resolveLocaleAndOptions(args, injectDefaultLocale) {
        let locale = args[0];
        let options = args[1];
        if (
          args.length === 1 &&
          typeof locale === 'object' &&
          locale !== null &&
          !Array.isArray(locale) &&
          !isIntlLocaleObj(locale)
        ) {
          options = locale;
          locale = undefined;
        }
        if (locale === undefined && injectDefaultLocale) {
          locale = cache.locale;
        }
        return { locale, options };
      }

      const realDTF = WinIntl.DateTimeFormat;
      if (realDTF) {
        const wrappedDTF = function DateTimeFormat() {
          const { locale, options } = resolveLocaleAndOptions(arguments, langActive());
          let opts = options;
          if (tzActive()) {
            opts = (options && typeof options === 'object') ? Object.assign({}, options) : {};
            if (opts.timeZone === undefined) opts.timeZone = cache.timezone;
          }
          if (opts === undefined && locale === undefined) return new realDTF();
          if (opts === undefined) return new realDTF(locale);
          return new realDTF(locale, opts);
        };
        wrappedDTF.prototype = realDTF.prototype;
        if (realDTF.supportedLocalesOf) {
          wrappedDTF.supportedLocalesOf = nativize(
            realDTF.supportedLocalesOf.bind(realDTF),
            'supportedLocalesOf',
            1
          );
        }
        nativize(wrappedDTF, 'DateTimeFormat', 0);
        try { WinIntl.DateTimeFormat = wrappedDTF; } catch (_) {}
      }

      function wrapLocaleOnlyIntl(name, requireNew) {
        const realCtor = WinIntl[name];
        if (!realCtor) return;
        const wrapped = function () {
          if (requireNew && !new.target) {
            throw new win.TypeError(`Constructor Intl.${name} requires 'new'`);
          }
          const { locale, options } = resolveLocaleAndOptions(arguments, langActive());
          if (arguments.length === 0) {
            return locale === undefined ? new realCtor() : new realCtor(locale);
          }
          if (options === undefined) {
            return new realCtor(locale);
          }
          return new realCtor(locale, options);
        };
        wrapped.prototype = realCtor.prototype;
        if (realCtor.supportedLocalesOf) {
          wrapped.supportedLocalesOf = nativize(
            realCtor.supportedLocalesOf.bind(realCtor),
            'supportedLocalesOf',
            1
          );
        }
        nativize(wrapped, name, 0);
        try { WinIntl[name] = wrapped; } catch (_) {}
      }

      wrapLocaleOnlyIntl('NumberFormat', false);
      wrapLocaleOnlyIntl('Collator', false);
      wrapLocaleOnlyIntl('RelativeTimeFormat', true);
      wrapLocaleOnlyIntl('PluralRules', true);
      wrapLocaleOnlyIntl('ListFormat', true);
      wrapLocaleOnlyIntl('DisplayNames', true);
      wrapLocaleOnlyIntl('Segmenter', true);
    })();

    // 4. Regional font masking (Canvas, OffscreenCanvas, CSS, CSSOM, FontFaceSet, LocalFonts)
    (function installFontMask() {
      if (!Fonts) return;

      function patchFontDescriptor(proto, prop, isCssText) {
        if (!proto) return;
        let desc;
        try { desc = Object.getOwnPropertyDescriptor(proto, prop); } catch (_) { return; }
        if (!desc || typeof desc.set !== 'function') return;

        const realSet = desc.set;
        const realGet = desc.get;

        const wrappedSet = nativize(function (value) {
          if (fontMaskActive() && typeof value === 'string' && Fonts.containsBlockedFont(value)) {
            const rewritten = isCssText ? Fonts.rewriteCssText(value) : Fonts.rewriteFontSpec(value);
            if (rewritten !== value) {
              let map = rawFontRestore.get(this);
              if (!map) { map = Object.create(null); rawFontRestore.set(this, map); }
              map[prop] = extractFirstBlocked(value) || value;
            }
            return Reflect.apply(realSet, this, [rewritten]);
          }
          const map = rawFontRestore.get(this);
          if (map) delete map[prop];
          return Reflect.apply(realSet, this, [value]);
        }, `set ${prop}`, 1);

        const wrappedGet = typeof realGet === 'function'
          ? nativize(function () {
            const out = Reflect.apply(realGet, this, arguments);
            if (typeof out === 'string' && out.includes(Fonts.MASKED_FAMILY)) {
              const map = rawFontRestore.get(this);
              const orig = map && map[prop];
              if (orig) return out.split(Fonts.MASKED_FAMILY).join(orig);
            }
            return out;
          }, `get ${prop}`, 0)
          : desc.get;

        try {
          Object.defineProperty(proto, prop, {
            ...desc,
            get: wrappedGet,
            set: wrappedSet,
          });
        } catch (_) {}
      }

      patchFontDescriptor(
        typeof win.CanvasRenderingContext2D === 'function' && win.CanvasRenderingContext2D.prototype,
        'font',
        false
      );
      patchFontDescriptor(
        typeof win.OffscreenCanvasRenderingContext2D === 'function' && win.OffscreenCanvasRenderingContext2D.prototype,
        'font',
        false
      );

      const styleProto = typeof win.CSSStyleDeclaration === 'function' && win.CSSStyleDeclaration.prototype;
      patchFontDescriptor(styleProto, 'font', false);
      patchFontDescriptor(styleProto, 'fontFamily', false);
      patchFontDescriptor(styleProto, 'cssText', true);

      if (styleProto && typeof styleProto.setProperty === 'function') {
        const realSetProperty = styleProto.setProperty;
        const wrappedSetProperty = nativize(function setProperty(name, value, priority) {
          const isFontProp = /^(?:font|font-family)$/i.test(String(name));
          if (isFontProp && fontMaskActive() && typeof value === 'string' && Fonts.containsBlockedFont(value)) {
            const rewritten = Fonts.rewriteFontSpec(value);
            let map = rawFontRestore.get(this);
            if (!map) { map = Object.create(null); rawFontRestore.set(this, map); }
            map[String(name).toLowerCase() === 'font' ? 'font' : 'fontFamily'] = extractFirstBlocked(value) || value;
            return Reflect.apply(realSetProperty, this, [name, rewritten, priority]);
          }
          return Reflect.apply(realSetProperty, this, arguments);
        }, 'setProperty', 2);
        try {
          Object.defineProperty(styleProto, 'setProperty', {
            value: wrappedSetProperty, writable: true, enumerable: true, configurable: true,
          });
        } catch (_) {}
      }

      const sheetProto = typeof win.CSSStyleSheet === 'function' && win.CSSStyleSheet.prototype;
      if (sheetProto) {
        if (typeof sheetProto.insertRule === 'function') {
          const realInsertRule = sheetProto.insertRule;
          const wrappedInsertRule = nativize(function insertRule(rule, index) {
            const nextRule = (fontMaskActive() && typeof rule === 'string')
              ? Fonts.rewriteCssText(rule) : rule;
            return arguments.length >= 2
              ? Reflect.apply(realInsertRule, this, [nextRule, index])
              : Reflect.apply(realInsertRule, this, [nextRule]);
          }, 'insertRule', 1);
          try { sheetProto.insertRule = wrappedInsertRule; } catch (_) {}
        }
        if (typeof sheetProto.replaceSync === 'function') {
          const realReplaceSync = sheetProto.replaceSync;
          const wrappedReplaceSync = nativize(function replaceSync(text) {
            const next = (fontMaskActive() && typeof text === 'string')
              ? Fonts.rewriteCssText(text) : text;
            return Reflect.apply(realReplaceSync, this, [next]);
          }, 'replaceSync', 1);
          try { sheetProto.replaceSync = wrappedReplaceSync; } catch (_) {}
        }
        if (typeof sheetProto.replace === 'function') {
          const realReplace = sheetProto.replace;
          const wrappedReplace = nativize(function replace(text) {
            const next = (fontMaskActive() && typeof text === 'string')
              ? Fonts.rewriteCssText(text) : text;
            return Reflect.apply(realReplace, this, [next]);
          }, 'replace', 1);
          try { sheetProto.replace = wrappedReplace; } catch (_) {}
        }
      }

      const fontSetProto = typeof win.FontFaceSet === 'function' && win.FontFaceSet.prototype;
      if (fontSetProto) {
        if (typeof fontSetProto.check === 'function') {
          const realCheck = fontSetProto.check;
          const wrappedCheck = nativize(function check(font, text) {
            if (fontMaskActive() && Fonts.containsBlockedFont(font)) return false;
            return Reflect.apply(realCheck, this, arguments);
          }, 'check', 1);
          try {
            Object.defineProperty(fontSetProto, 'check', {
              value: wrappedCheck, writable: true, enumerable: true, configurable: true,
            });
          } catch (_) {}
        }
        if (typeof fontSetProto.load === 'function') {
          const realLoad = fontSetProto.load;
          const wrappedLoad = nativize(function load(font, text) {
            if (fontMaskActive() && Fonts.containsBlockedFont(font)) {
              return Promise.resolve([]);
            }
            return Reflect.apply(realLoad, this, arguments);
          }, 'load', 1);
          try {
            Object.defineProperty(fontSetProto, 'load', {
              value: wrappedLoad, writable: true, enumerable: true, configurable: true,
            });
          } catch (_) {}
        }
      }

      if (typeof win.queryLocalFonts === 'function') {
        const realQueryLocalFonts = win.queryLocalFonts;
        const wrappedQueryLocalFonts = nativize(async function queryLocalFonts(options) {
          const fonts = await Reflect.apply(realQueryLocalFonts, this, arguments);
          if (!fontMaskActive() || !Array.isArray(fonts)) return fonts;
          return fonts.filter((f) => {
            if (!f) return true;
            return !(
              Fonts.isBlockedFamilyName(f.family) ||
              Fonts.isBlockedFamilyName(f.fullName) ||
              Fonts.isBlockedFamilyName(f.postscriptName)
            );
          });
        }, 'queryLocalFonts', 0);
        try {
          Object.defineProperty(win, 'queryLocalFonts', {
            value: wrappedQueryLocalFonts, writable: true, enumerable: true, configurable: true,
          });
        } catch (_) {}
      }
    })();

    // 5. Synchronous iframe realm hook (closes about:blank / srcdoc bypass)
    (function patchIframeAccessors() {
      const IFrameProto = typeof win.HTMLIFrameElement === 'function'
        ? win.HTMLIFrameElement.prototype : null;
      if (!IFrameProto) return;

      const cwDesc = Object.getOwnPropertyDescriptor(IFrameProto, 'contentWindow');
      if (cwDesc && typeof cwDesc.get === 'function') {
        const realCWGet = cwDesc.get;
        const wrappedCWGet = nativize(function contentWindow() {
          const childWin = Reflect.apply(realCWGet, this, arguments);
          if (childWin) {
            try { patchRealm(childWin); } catch (_) {}
          }
          return childWin;
        }, 'get contentWindow', 0);
        try {
          Object.defineProperty(IFrameProto, 'contentWindow', {
            ...cwDesc,
            get: wrappedCWGet,
          });
        } catch (_) {}
      }

      const cdDesc = Object.getOwnPropertyDescriptor(IFrameProto, 'contentDocument');
      if (cdDesc && typeof cdDesc.get === 'function') {
        const realCDGet = cdDesc.get;
        const wrappedCDGet = nativize(function contentDocument() {
          const childDoc = Reflect.apply(realCDGet, this, arguments);
          if (childDoc && childDoc.defaultView) {
            try { patchRealm(childDoc.defaultView); } catch (_) {}
          }
          return childDoc;
        }, 'get contentDocument', 0);
        try {
          Object.defineProperty(IFrameProto, 'contentDocument', {
            ...cdDesc,
            get: wrappedCDGet,
          });
        } catch (_) {}
      }
    })();
  }

  // Install synchronously into the current realm before any page script runs.
  patchRealm(window);

  // Safety net: never leave pending geolocation callbacks hanging forever.
  setTimeout(() => {
    if (readyResolve) { readyResolve(); readyResolve = null; }
  }, 8000);
})();
