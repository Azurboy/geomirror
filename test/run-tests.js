#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const TZ = require(path.join(__dirname, '..', 'lib', 'timezone.js'));
const Locale = require(path.join(__dirname, '..', 'lib', 'locale.js'));
const Fonts = require(path.join(__dirname, '..', 'lib', 'font-mask.js'));
const IPLoc = require(path.join(__dirname, '..', 'lib', 'providers.js'));
const GeoUtil = require(path.join(__dirname, '..', 'lib', 'geo.js'));

let passed = 0;
const asyncTests = [];

function test(name, fn) {
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      asyncTests.push(
        out.then(
          () => {
            passed += 1;
            console.log(`PASS ${name}`);
          },
          (error) => {
            console.error(`FAIL ${name}`);
            console.error(error && error.stack ? error.stack : error);
            process.exitCode = 1;
          }
        )
      );
      return;
    }
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  }
}

function eq(actual, expected) {
  assert.deepStrictEqual(actual, expected);
}

test('timezone offsets are DST-aware and use the supplied Date instance', () => {
  eq(TZ.tzOffsetMinutes('America/Los_Angeles', new Date('2026-06-15T12:00:00Z')), 420);
  eq(TZ.tzOffsetMinutes('America/Los_Angeles', new Date('2026-01-15T12:00:00Z')), 480);
  eq(TZ.tzOffsetMinutes('Europe/London', new Date('2026-06-15T12:00:00Z')), -60);
  eq(TZ.tzOffsetMinutes('Europe/London', new Date('2026-01-15T12:00:00Z')), 0);
  eq(TZ.tzOffsetMinutes('Asia/Tokyo', new Date('2026-06-15T12:00:00Z')), -540);
  eq(TZ.tzOffsetMinutes('Asia/Shanghai', new Date('2026-06-15T12:00:00Z')), -480);
});

test('timezone helper returns null for invalid IANA timezone', () => {
  eq(TZ.tzOffsetMinutes('Not/A_Zone', new Date('2026-06-15T12:00:00Z')), null);
});

test('timezone helper preserves Invalid Date semantics', () => {
  assert(Number.isNaN(TZ.tzOffsetMinutes('America/Los_Angeles', new Date('invalid'))));
  eq(TZ.formatDateToString('Asia/Tokyo', new Date('invalid')), 'Invalid Date');
  eq(TZ.formatDateString('Asia/Tokyo', new Date('invalid')), 'Invalid Date');
  eq(TZ.formatTimeString('Asia/Tokyo', new Date('invalid')), 'Invalid Date');
});

test('timezone formatting and wallTimeToUtcMs stay consistent across DST', () => {
  const summerUtc = new Date('2026-06-15T00:00:00Z');
  eq(TZ.formatDateString('Asia/Tokyo', summerUtc), 'Mon Jun 15 2026');
  assert(TZ.formatTimeString('Asia/Tokyo', summerUtc).startsWith('09:00:00 GMT+0900'));
  assert(TZ.formatDateToString('Asia/Tokyo', summerUtc).startsWith('Mon Jun 15 2026 09:00:00 GMT+0900'));

  const laSummer = TZ.wallTimeToUtcMs('America/Los_Angeles', 2026, 5, 15, 12, 0, 0, 0, true);
  eq(new Date(laSummer).toISOString(), '2026-06-15T19:00:00.000Z');

  const laWinter = TZ.wallTimeToUtcMs('America/Los_Angeles', 2026, 0, 15, 12, 0, 0, 0, true);
  eq(new Date(laWinter).toISOString(), '2026-01-15T20:00:00.000Z');

  // DST spring-forward day in LA (2026-03-08: 02:00 PST -> 03:00 PDT)
  const laAfterSpring = TZ.wallTimeToUtcMs('America/Los_Angeles', 2026, 2, 8, 4, 0, 0, 0, true);
  eq(new Date(laAfterSpring).toISOString(), '2026-03-08T11:00:00.000Z');
});

test('locale inference handles country defaults', () => {
  eq(Locale.localeFor('JP', 'Asia/Tokyo'), {
    language: 'ja-JP',
    languages: ['ja-JP', 'ja', 'en-US', 'en'],
    acceptLanguage: 'ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7',
  });
  eq(Locale.localeFor('BR', 'America/Sao_Paulo').language, 'pt-BR');
  eq(Locale.localeFor('US', 'America/New_York').language, 'en-US');
});

test('locale inference uses timezone tie-breakers and avoids SG Chinese leak', () => {
  eq(Locale.localeFor('CA', 'America/Montreal').language, 'fr-CA');
  eq(Locale.localeFor('CA', 'America/Toronto').language, 'en-CA');
  eq(Locale.localeFor('BE', 'Europe/Brussels').languages, ['nl-BE', 'nl', 'fr-BE', 'fr', 'en']);
  eq(Locale.localeFor('SG', 'Asia/Singapore').languages, ['en-SG', 'en']);
});

test('locale inference falls back to neutral English', () => {
  eq(Locale.localeFor('ZZ', null), {
    language: 'en-US',
    languages: ['en-US', 'en'],
    acceptLanguage: 'en-US,en;q=0.9',
  });
});

test('IP providers parse timezone fields without discarding location fields', () => {
  const providers = Object.fromEntries(IPLoc.IP_PROVIDERS.map((provider) => [provider.name, provider]));

  eq(providers['ipwho.is'].parse({
    ip: '203.0.113.1',
    city: 'Tokyo',
    region: 'Tokyo',
    country: 'Japan',
    country_code: 'JP',
    latitude: 35.6895,
    longitude: 139.6917,
    connection: { isp: 'Example ISP' },
    timezone: { id: 'Asia/Tokyo' },
  }), {
    ip: '203.0.113.1',
    city: 'Tokyo',
    region: 'Tokyo',
    country: 'Japan',
    countryCode: 'JP',
    lat: 35.6895,
    lon: 139.6917,
    isp: 'Example ISP',
    timezone: 'Asia/Tokyo',
  });

  eq(providers['ipapi.co'].parse({
    ip: '203.0.113.2',
    city: 'Los Angeles',
    region: 'California',
    country_name: 'United States',
    country_code: 'US',
    latitude: '34.05',
    longitude: '-118.24',
    org: 'Example Org',
    timezone: 'America/Los_Angeles',
  }).timezone, 'America/Los_Angeles');

  eq(providers['ipinfo.io'].parse({
    ip: '203.0.113.3',
    city: 'London',
    region: 'England',
    country: 'GB',
    loc: '51.5072,-0.1276',
    org: 'Example Org',
    timezone: 'Europe/London',
  }).timezone, 'Europe/London');
});

test('preferred providers run before the location-only fallback', () => {
  eq(IPLoc.IP_PROVIDERS[0].name, 'ipapi.co');
  const fallback = IPLoc.IP_PROVIDERS[IPLoc.IP_PROVIDERS.length - 1];
  eq(fallback.name, 'reallyfreegeoip');
  eq(fallback.parse({
    ip: '203.0.113.4',
    latitude: 34.05,
    longitude: -118.24,
  }).timezone, null);
  assert(
    IPLoc.IP_PROVIDERS.slice(0, -1).some((provider) =>
      provider.parse(provider.name === 'ipwho.is'
        ? { timezone: { id: 'America/Los_Angeles' } }
        : { timezone: 'America/Los_Angeles' }
      ).timezone === 'America/Los_Angeles'
    )
  );
});

test('getIPLocation races providers with cache:no-store and aborts stalled peers', async () => {
  const realFetch = global.fetch;
  let abortedCount = 0;
  let sawNoStore = true;

  global.fetch = (url, opts) => {
    if (!opts || opts.cache !== 'no-store') sawNoStore = false;
    if (url.includes('ipapi.co')) {
      // Simulate stalled provider body after 200 OK
      return Promise.resolve({
        ok: true,
        json: () => new Promise((_, reject) => {
          opts.signal.addEventListener('abort', () => {
            abortedCount += 1;
            reject(new Error('aborted'));
          });
        }),
      });
    }
    if (url.includes('ipwho.is')) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          ip: '198.51.100.7',
          city: 'Tokyo',
          region: 'Tokyo',
          country: 'Japan',
          country_code: 'JP',
          latitude: 35.6895,
          longitude: 139.6917,
          connection: { isp: 'TestNet' },
          timezone: { id: 'Asia/Tokyo' },
        }),
      });
    }
    return new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => {
        abortedCount += 1;
        reject(new Error('aborted'));
      });
    });
  };

  try {
    const start = Date.now();
    const res = await IPLoc.getIPLocation('', { timeoutMs: 2000 });
    const elapsed = Date.now() - start;
    assert(sawNoStore, 'expected cache: no-store on all IP fetches');
    assert(elapsed < 1000, `expected fast concurrent race, took ${elapsed}ms`);
    eq(res.ip, '198.51.100.7');
    eq(res.timezone, 'Asia/Tokyo');
    eq(res.provider, 'ipwho.is');
    assert(abortedCount >= 1, 'expected stalled peers to be aborted');
  } finally {
    global.fetch = realFetch;
  }
});

test('fetchOverpass enforces full-body timeout when all mirrors stall after headers', async () => {
  const realFetch = global.fetch;
  global.fetch = (_url, opts) => Promise.resolve({
    ok: true,
    json: () => new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });

  try {
    const start = Date.now();
    const ways = await GeoUtil.fetchOverpass(35.68, 139.69, 2500, 10, 120);
    const elapsed = Date.now() - start;
    eq(ways, null);
    assert(elapsed < 1000, `expected bounded timeout, took ${elapsed}ms`);
  } finally {
    global.fetch = realFetch;
  }
});

test('font mask uses neutral token and recognizes Linux/CJK/TC/vendor fonts', () => {
  assert(!/geomirror/i.test(Fonts.MASKED_FAMILY), 'MASKED_FAMILY must not leak extension name');
  for (const probe of [
    "72px 'PingFang SC', sans-serif",
    '72px "Noto Sans CJK SC", sans-serif',
    '72px "WenQuanYi Micro Hei", monospace',
    '72px "Source Han Sans CN", serif',
    '72px "Microsoft JhengHei", sans-serif',
    '72px "Alibaba PuHuiTi", sans-serif',
    '72px "HONOR Sans", sans-serif',
    '72px "DingTalk JinBuTi", sans-serif',
    '72px "Douyin Sans", sans-serif',
    '72px "HYQiHei", sans-serif',
    '16px MiSans',
    '12px FZCustomFont',
  ]) {
    assert(Fonts.containsBlockedFont(probe), `expected blocked font match: ${probe}`);
  }
  assert(!Fonts.containsBlockedFont('16px Arial, sans-serif'));
  assert(!Fonts.containsBlockedFont('16px myWPSfont, fooFZ123, sans-serif'));
});

test('font mask rewrites only regional font families and preserves non-font CSS', () => {
  eq(
    Fonts.rewriteFontSpec("72px 'PingFang SC', monospace"),
    `72px '${Fonts.MASKED_FAMILY}', monospace`
  );
  eq(Fonts.rewriteFontSpec('16px Arial, sans-serif'), '16px Arial, sans-serif');
  eq(
    Fonts.rewriteCssText("background: url(/img/WPS_logo.png); font-family: 'Microsoft YaHei', sans-serif;"),
    `background: url(/img/WPS_logo.png); font-family: '${Fonts.MASKED_FAMILY}', sans-serif;`
  );
});

test('font mask stays off for Chinese exit profiles', () => {
  assert(Fonts.isChineseProfile('zh-CN', 'Asia/Shanghai'));
  assert(Fonts.isChineseProfile('en-US', 'Asia/Hong_Kong'));
  assert(!Fonts.isChineseProfile('en-US', 'America/Los_Angeles'));
});

test('background syncHeaderRule is decoupled from location enabled flag', () => {
  const bg = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  assert(!/settings\.enabled\s*&&\s*settings\.langEnabled/.test(bg), 'Accept-Language rule must not depend on location enabled toggle');
});

test('manifest includes helpers before MAIN-world injector, iframe flags, and privacy permission', () => {
  const manifest = require(path.join(__dirname, '..', 'manifest.json'));
  const mainScript = manifest.content_scripts.find((script) => script.world === 'MAIN');
  assert(mainScript, 'MAIN world content script is missing');
  eq(mainScript.js, ['lib/timezone.js', 'lib/font-mask.js', 'content-inject.js']);
  assert.strictEqual(mainScript.match_about_blank, true);
  assert.strictEqual(mainScript.match_origin_as_fallback, true);
  assert(manifest.permissions.includes('declarativeNetRequest'), 'DNR permission is required for Accept-Language');
  assert(manifest.permissions.includes('privacy'), 'privacy permission is required for WebRTC leak guard');
});

Promise.all(asyncTests).then(() => {
  if (process.exitCode) {
    console.error('\nTests failed.');
    process.exit(process.exitCode);
  } else {
    console.log(`\n${passed} tests passed.`);
  }
});
