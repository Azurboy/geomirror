# GeoMirror technical notes

## Purpose

GeoMirror aligns the browser-visible profile with the current proxy/VPN exit IP. It does not change the network IP itself; it changes browser surfaces that otherwise commonly contradict the proxy location.

The extension currently spoofs:

- HTML5 geolocation (`navigator.geolocation`)
- geolocation permission query result
- JavaScript timezone offset (`Date.prototype.getTimezoneOffset`)
- default `Intl.DateTimeFormat` timezone
- `navigator.language`
- `navigator.languages`
- default `Intl.NumberFormat`, `Intl.Collator`, and `Intl.DateTimeFormat` locale
- outgoing `Accept-Language` header via `declarativeNetRequest`
- Chinese system/vendor font availability for non-Chinese exit profiles

## Runtime flow

1. `background.js` detects the visible exit IP location using multiple IP providers.
2. `lib/providers.js` normalizes provider responses and preserves IANA timezone IDs when providers return them.
3. `lib/geo.js` chooses a nearby residential-looking coordinate using Overpass/OpenStreetMap, with fallback logic when Overpass is unavailable.
4. `lib/locale.js` infers a plausible locale bundle from country code and timezone.
5. `background.js` stores the computed override and status in extension-local storage.
6. `content-bridge.js` runs in the isolated extension world, reads storage, and publishes the payload to `<html data-geomirror="...">`.
7. `content-inject.js` runs in the page MAIN world at `document_start`, installs a neutral synchronous bootstrap, reads the bridge payload, and patches browser APIs before normal page scripts run.
8. `background.js` installs a dynamic DNR rule to set the outgoing `Accept-Language` request header when language spoofing is enabled.

## Browser packaging

- Chrome loads the repository root with `manifest.json`; its service worker loads the helper libraries with `importScripts()`.
- Firefox 128+ is built with `node tools/build-firefox.js` and loaded from `dist/firefox/manifest.json`. Its background page lists the helper libraries before `background.js`, because background pages do not provide `importScripts()`.
- The Firefox manifest includes an enabled empty static DNR ruleset so its dynamic `Accept-Language` rule remains reliable across browser restarts on affected Firefox releases.

## Why there are two content scripts

Isolated-world scripts can access extension storage, but page scripts cannot see their JavaScript objects. MAIN-world scripts can patch page-visible browser APIs, but cannot use extension APIs.

The bridge solves this split:

- `content-bridge.js`: isolated world, has extension storage, writes JSON into a DOM attribute.
- `content-inject.js`: MAIN world, reads that DOM attribute, patches page-visible APIs.

## Timezone implementation

`lib/timezone.js` computes the JavaScript `getTimezoneOffset` value for an IANA timezone at a specific `Date` instance. It uses `Intl.DateTimeFormat(..., { timeZone })` to format the same UTC instant as local wall time, then converts the difference back to the JavaScript sign convention:

- UTC+9 returns `-540`
- UTC-7 returns `+420`
- UTC-8 returns `+480`

This is DST-aware. The patched `Date.prototype.getTimezoneOffset` passes `this`, so historical/future dates use the correct offset for that date instead of the current offset.

### First-read protection

MAIN-world scripts cannot synchronously read extension-local storage. Without a
bootstrap, an inline page script can read the real host timezone before the
isolated-world bridge publishes the exit profile. GeoMirror therefore installs
the timezone and locale wrappers immediately with a neutral `Etc/UTC` /
`en-US` bootstrap. The stored exit-IP profile replaces it as soon as the bridge
responds. This prevents an initial `Asia/Shanghai` / UTC+8 leak.

The provider chain also continues past a valid location-only response until it
finds a provider with an IANA timezone. If every timezone-capable provider
fails, the injector retains the neutral bootstrap rather than restoring the
host timezone.

## Language implementation

IP providers generally do not return a real user language. `lib/locale.js` uses deterministic offline inference:

- country code provides the default locale
- timezone refines multilingual countries where useful
- fallback is `en-US,en`

The resulting bundle is used for both JS-visible locale values and the HTTP `Accept-Language` header.

## Regional font masking

When the exit profile is not Chinese and the font mask is enabled, GeoMirror
rewrites probes for common Chinese system and vendor fonts to a deliberately
unavailable family. Covered browser surfaces:

- `CanvasRenderingContext2D.font`
- `OffscreenCanvasRenderingContext2D.font`
- inline `CSSStyleDeclaration.font`, `fontFamily`, `cssText`, and `setProperty`
- `FontFaceSet.check` / `document.fonts.check`

This covers the common canvas-width and DOM-width availability probes for
PingFang, Hiragino Sans GB, ST fonts, Microsoft YaHei, SimSun, MiSans,
HarmonyOS Sans, OPPO Sans, vivo Sans, WPS, and Founder/FZ families. The mask
automatically stays inactive for `zh-*` locales and Chinese-region timezones.

## Limitations

- This is browser-surface alignment, not a full anti-fingerprinting system.
- Locale inference is heuristic.
- Provider timezone quality depends on the IP geolocation provider.
- Some pages can use high-entropy fingerprinting surfaces not covered here.
- Extensions cannot modify every possible low-level browser/network signal.
- The extension cannot change the timezone seen by native programs such
  as Claude Code; it changes web-page JavaScript surfaces only.

## Testing

Run:

```bash
node test/run-tests.js
node test/inject-smoke.js
node --check background.js
node --check content-inject.js
node --check content-bridge.js
node --check lib/providers.js
node --check lib/locale.js
node --check lib/timezone.js
node --check lib/font-mask.js
node --check popup.js
node tools/build-firefox.js
```

Manual browser verification:

1. Chrome: open `chrome://extensions`, enable Developer mode, and load this directory as an unpacked extension.
2. Firefox 128+: run `node tools/build-firefox.js`, then open `about:debugging#/runtime/this-firefox` and load `dist/firefox/manifest.json` as a temporary add-on.
3. Trigger refresh in the popup.
4. On a test page, verify:
   - `navigator.geolocation.getCurrentPosition(...)`
   - `navigator.language`
   - `navigator.languages`
   - `Intl.DateTimeFormat().resolvedOptions()`
   - `new Date().getTimezoneOffset()`
   - Network request `Accept-Language` header in DevTools.
