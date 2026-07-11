# Privacy Policy

GeoMirror is designed to be minimal and auditable. This page describes exactly
what data the extension touches, where it goes, and where it does **not** go.

## The short version

GeoMirror has no project backend, sends no telemetry, collects no analytics,
and makes only the public-provider requests listed below. Those requests are
necessary to discover the current exit IP profile and select/display a matching
location.

## What the extension does

1. On startup, on a schedule, and when you click *Refresh*, the background
   context asks a geolocation service for the location of your current
   **outbound IP**. The request follows the browser's network path and normally
   uses the proxy/VPN exit; dual-stack split routing can produce different IPv4
   and IPv6 observations.
2. It then queries the OpenStreetMap Overpass API for residential roads near
   that location and picks a point on one of them as the override coordinate.
3. It optionally asks BigDataCloud for a human-readable address of that point,
   purely so the popup can display it.
4. Content scripts apply the chosen coordinate, timezone, locale/language, and
   regional-font policy to page-visible browser APIs. They do not read page
   text, cookies, forms, credentials, or browsing history.

## Network requests (the complete list)

| Host | Purpose | Data sent |
| --- | --- | --- |
| `reallyfreegeoip.org` | Primary IP geolocation | GET request only — your exit IP is visible to the service as the source address |
| `ipwho.is` | Fallback IP geolocation | GET only |
| `ipapi.co` | Fallback IP geolocation | GET only |
| `ipinfo.io` | Fallback IP geolocation; optional token if you provide one | GET; your token if entered |
| `api.ipify.org` | IPv4-only exit probe | GET only |
| `api6.ipify.org` | IPv6-only exit probe | GET only |
| `overpass-api.de`, `overpass.kumi.systems`, `maps.mail.ru/osm/tools/overpass` | Find nearby residential roads (OpenStreetMap) | The exit-IP latitude/longitude |
| `api.bigdatacloud.net` | Reverse-geocode the chosen point for display | The chosen override latitude/longitude |

These are the **only** outbound connections the extension ever makes. They are
declared in the browser-specific manifest under `host_permissions`, so you can
verify them before granting the extension access.

GeoMirror is therefore **not a zero-network extension**. Automatic public-exit
matching requires querying an IP information source. The privacy guarantee is
that the network boundary is explicit and auditable—not that no request exists.

## What is stored, and where

- The detected IP profile, the chosen override coordinate, and your settings are stored
  **locally** in the browser's extension storage. They never leave your machine.
- Nothing is written to disk outside the browser's own extension storage.

## What the extension does NOT do

- No analytics, no telemetry, no crash reporting, no tracking pixels.
- No reading of page content, cookies, credentials, form data, or browsing
  history. Content scripts only override the documented geolocation, timezone,
  locale/language, and font-observation surfaces.
- No background data resale or "SDK" of any kind.
- No account, no sign-up, no login.

## A note on trust

This extension requests the permission "read and change all your data on all
websites". That permission is **required** because it must run a content script
on every site to override the geolocation API — there is no narrower way to do
this in Chrome or Firefox. It is also the kind of permission a malicious extension could
abuse, so you are right to scrutinize it. The source code is short and fully
auditable; `content-inject.js` only patches the browser APIs documented in the
repository, and the content scripts never read page content.

If you are privacy-conscious, you can run it unpacked from source so you can
read and rebuild it yourself at any time.

## Changes

Any future change to this policy will be reflected in this file and noted in the
changelog.
