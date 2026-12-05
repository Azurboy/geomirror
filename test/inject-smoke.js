#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');

function createHarness() {
  const windowListeners = { message: [] };
  const docListeners = {};

  class MockEvent {
    constructor(type) {
      this.type = type;
      this.stopped = false;
    }
    stopImmediatePropagation() { this.stopped = true; }
    stopPropagation() {}
  }

  const context = vm.createContext({
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    Event: MockEvent,
    addEventListener(type, fn, capture) {
      if (!windowListeners[type]) windowListeners[type] = [];
      windowListeners[type].push({ fn, capture: !!capture });
    },
    document: {
      documentElement: {
        _attrs: {},
        getAttribute(k) { return this._attrs[k] || null; },
        setAttribute(k, v) { this._attrs[k] = String(v); },
      },
      addEventListener(type, fn) {
        if (!docListeners[type]) docListeners[type] = [];
        docListeners[type].push(fn);
      },
      dispatchEvent(ev) {
        (docListeners[ev.type] || []).forEach((fn) => fn(ev));
      },
    },
  });

  vm.runInContext(`
    this.window = this;
    this.self = this;

    class Geolocation {
      constructor() { this.realCalls = 0; this.realWatches = 0; this.realClears = 0; }
      getCurrentPosition(ok) { this.realCalls += 1; ok({ coords: { latitude: 31.23, longitude: 121.47, accuracy: 50 }, timestamp: 1 }); }
      watchPosition() { this.realWatches += 1; return 77; }
      clearWatch() { this.realClears += 1; }
    }
    this.Geolocation = Geolocation;

    class PermissionStatus {
      constructor(name, state) { this.name = name; this._state = state; this.onchange = null; }
      get state() { return this._state; }
    }
    this.PermissionStatus = PermissionStatus;

    class Permissions {
      query(desc) { return Promise.resolve(new PermissionStatus(desc.name, 'prompt')); }
    }
    this.Permissions = Permissions;

    class Navigator {
      constructor() {
        this._geo = new Geolocation();
        this._perm = new Permissions();
      }
      get geolocation() { return this._geo; }
      get permissions() { return this._perm; }
      get language() { return 'zh-CN'; }
      get languages() { return Object.freeze(['zh-CN', 'zh']); }
    }
    this.Navigator = Navigator;
    this.navigator = new Navigator();

    class CanvasRenderingContext2D {
      constructor() { this._font = '10px sans-serif'; }
    }
    Object.defineProperty(CanvasRenderingContext2D.prototype, 'font', {
      configurable: true,
      enumerable: true,
      get() { return this._font; },
      set(value) { this._font = String(value); },
    });
    this.CanvasRenderingContext2D = CanvasRenderingContext2D;

    class OffscreenCanvasRenderingContext2D extends CanvasRenderingContext2D {}
    this.OffscreenCanvasRenderingContext2D = OffscreenCanvasRenderingContext2D;

    class CSSStyleDeclaration {
      constructor() { this._font = ''; this._fontFamily = ''; this._cssText = ''; }
      setProperty(name, value) { this[name] = value; }
    }
    for (const [prop, slot] of [
      ['font', '_font'],
      ['fontFamily', '_fontFamily'],
      ['cssText', '_cssText'],
    ]) {
      Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
        configurable: true,
        enumerable: true,
        get() { return this[slot]; },
        set(value) { this[slot] = String(value); },
      });
    }
    this.CSSStyleDeclaration = CSSStyleDeclaration;

    class CSSStyleSheet {
      constructor() { this.rules = []; this.text = ''; }
      insertRule(rule) { this.rules.push(rule); return this.rules.length - 1; }
      replaceSync(text) { this.text = text; }
      async replace(text) { this.text = text; return this; }
    }
    this.CSSStyleSheet = CSSStyleSheet;

    class FontFaceSet {
      check() { return true; }
      load() { return Promise.resolve([{}]); }
    }
    this.FontFaceSet = FontFaceSet;

    this.queryLocalFonts = async () => [
      { family: 'PingFang SC', fullName: 'PingFang SC Regular', postscriptName: 'PingFangSC-Regular' },
      { family: 'Noto Sans CJK SC', fullName: 'Noto Sans CJK SC', postscriptName: 'NotoSansCJKsc-Regular' },
      { family: 'Arial', fullName: 'Arial', postscriptName: 'ArialMT' },
    ];

    class HTMLIFrameElement {
      constructor(cw) { this._cw = cw; }
    }
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      enumerable: true,
      get() { return this._cw; },
    });
    this.HTMLIFrameElement = HTMLIFrameElement;
  `, context);

  for (const file of ['lib/timezone.js', 'lib/font-mask.js', 'content-inject.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }

  function deliverBridgePayload(payload) {
    let portHandler = null;
    const fakePort = {
      set onmessage(fn) { portHandler = fn; },
      close() {},
    };
    const ev = {
      source: context.window,
      data: { __env_sync_ch_9a3f__: 1 },
      ports: [fakePort],
      stopped: false,
      stopImmediatePropagation() { this.stopped = true; },
      stopPropagation() {},
    };
    for (const listener of windowListeners.message) {
      if (ev.stopped) break;
      listener.fn(ev);
    }
    if (portHandler) portHandler({ data: payload });
    return ev;
  }

  return { context, deliverBridgePayload, windowListeners };
}

(async () => {
  const { context, deliverBridgePayload, windowListeners } = createHarness();

  // Register a simulated page message listener AFTER document_start to confirm
  // the bridge handshake is completely invisible to page scripts.
  let pageSawBridgeMessage = false;
  windowListeners.message.push({
    fn: () => { pageSawBridgeMessage = true; },
    capture: false,
  });

  // 1. Stealth & zero-trace checks (synchronous bootstrap before bridge arrives)
  const stealth = vm.runInContext(`(() => {
    const winProps = Object.getOwnPropertyNames(window);
    const leaked = winProps.filter((k) => /geomirror|handoff/i.test(k));
    return {
      leaked,
      dataAttr: document.documentElement.getAttribute('data-geomirror'),
      tzoToString: Function.prototype.toString.call(Date.prototype.getTimezoneOffset),
      tzoOwnToString: Object.prototype.hasOwnProperty.call(Date.prototype.getTimezoneOffset, 'toString'),
      fnToStringSelf: Function.prototype.toString.call(Function.prototype.toString),
      navOwnLanguage: Object.prototype.hasOwnProperty.call(navigator, 'language'),
      langsFrozen: Object.isFrozen(navigator.languages),
      geoInstanceOf: navigator.geolocation instanceof Geolocation,
      bootstrapTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      bootstrapOffset: new Date('2026-07-06T00:00:00Z').getTimezoneOffset(),
      bootstrapLang: navigator.language,
    };
  })()`, context);

  assert.deepStrictEqual(Array.from(stealth.leaked), []);
  assert.strictEqual(stealth.dataAttr, null);
  assert.strictEqual(stealth.tzoToString, 'function getTimezoneOffset() { [native code] }');
  assert.strictEqual(stealth.tzoOwnToString, false);
  assert.strictEqual(stealth.fnToStringSelf, 'function toString() { [native code] }');
  assert.strictEqual(stealth.navOwnLanguage, false);
  assert.strictEqual(stealth.langsFrozen, true);
  assert.strictEqual(stealth.geoInstanceOf, true);
  assert.notStrictEqual(stealth.bootstrapTz, 'Asia/Shanghai');
  assert.strictEqual(stealth.bootstrapOffset, 0);
  assert.strictEqual(stealth.bootstrapLang, 'en-US');

  // 2. Regression: location-only payload with timezone:null must keep neutral UTC
  const ev1 = deliverBridgePayload({
    enabled: true,
    lat: 34.0636,
    lon: -118.2638,
    timezone: null,
    tzEnabled: true,
    langEnabled: true,
    fontEnabled: true,
    locale: 'en-US',
    languages: ['en-US', 'en'],
  });
  assert.strictEqual(ev1.stopped, true);
  assert.strictEqual(pageSawBridgeMessage, false, 'page listener must never see bridge handshake');
  assert.strictEqual(
    vm.runInContext(`new Date('2026-07-06T00:00:00Z').getTimezoneOffset()`, context),
    0
  );

  // 3. Deliver Tokyo profile and verify Date, Intl, Font masking & readback
  deliverBridgePayload({
    enabled: true,
    lat: 35.6895,
    lon: 139.6917,
    acc: 25,
    timezone: 'Asia/Tokyo',
    tzEnabled: true,
    langEnabled: true,
    fontEnabled: true,
    locale: 'ja-JP',
    languages: ['ja-JP', 'ja', 'en-US', 'en'],
  });

  const tokyoCheck = await vm.runInContext(`(async () => {
    const d0 = new Date('2026-06-15T00:00:00Z');
    const dConstructed = new Date(2026, 5, 15, 9, 0, 0);
    const dMut = new Date('2026-06-15T00:00:00Z');
    dMut.setHours(15, 30, 0, 0);

    const canvas = new CanvasRenderingContext2D();
    canvas.font = "72px 'PingFang SC', monospace";
    const rawCanvasInternal = canvas._font;
    const readbackCanvas = canvas.font;

    const style = new CSSStyleDeclaration();
    style.cssText = "background: url(/WPS_logo.png); font-family: 'Microsoft YaHei', sans-serif;";

    const sheet = new CSSStyleSheet();
    sheet.insertRule(".p { font-family: 'MiSans', monospace; }");

    const localFonts = await window.queryLocalFonts();
    const perm = await navigator.permissions.query({ name: 'geolocation' });
    const fontLoadBlocked = await new FontFaceSet().load('16px "Noto Sans CJK SC"');

    return {
      isDateInstance: d0 instanceof Date,
      dateCallStr: Date(),
      offset: d0.getTimezoneOffset(),
      hours: d0.getHours(),
      toString: d0.toString(),
      toDateString: d0.toDateString(),
      toTimeString: d0.toTimeString(),
      constructedIso: dConstructed.toISOString(),
      mutHours: dMut.getHours(),
      mutMinutes: dMut.getMinutes(),
      mutIso: dMut.toISOString(),
      dtfTz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dtfLocale: Intl.DateTimeFormat().resolvedOptions().locale,
      numFmtArrayLocale: new Intl.NumberFormat(['de-DE']).resolvedOptions().locale,
      numFmtUndefLocale: new Intl.NumberFormat(undefined, { style: 'decimal' }).resolvedOptions().locale,
      rtfLocale: new Intl.RelativeTimeFormat().resolvedOptions().locale,
      pluralLocale: new Intl.PluralRules().resolvedOptions().locale,
      navLang: navigator.language,
      navLangs: Array.from(navigator.languages),
      rawCanvasInternal,
      readbackCanvas,
      rawStyleCssText: style._cssText,
      sheetRule: sheet.rules[0],
      fontCheckBlocked: new FontFaceSet().check("12px 'HarmonyOS Sans SC'"),
      fontCheckLinuxBlocked: new FontFaceSet().check('72px "WenQuanYi Micro Hei"'),
      fontLoadBlockedLen: fontLoadBlocked.length,
      fontCheckAllowed: new FontFaceSet().check('12px Arial'),
      localFontFamilies: localFonts.map((f) => f.family),
      permState: perm.state,
      permInstanceOf: perm instanceof PermissionStatus,
    };
  })()`, context);

  assert.strictEqual(tokyoCheck.isDateInstance, true);
  assert(tokyoCheck.dateCallStr.includes('GMT+0900'));
  assert.strictEqual(tokyoCheck.offset, -540);
  assert.strictEqual(tokyoCheck.hours, 9);
  assert(tokyoCheck.toString.includes('09:00:00 GMT+0900'));
  assert.strictEqual(tokyoCheck.toDateString, 'Mon Jun 15 2026');
  assert(tokyoCheck.toTimeString.includes('09:00:00 GMT+0900'));
  assert.strictEqual(tokyoCheck.constructedIso, '2026-06-15T00:00:00.000Z');
  assert.strictEqual(tokyoCheck.mutHours, 15);
  assert.strictEqual(tokyoCheck.mutMinutes, 30);
  assert.strictEqual(tokyoCheck.mutIso, '2026-06-15T06:30:00.000Z');
  assert.strictEqual(tokyoCheck.dtfTz, 'Asia/Tokyo');
  assert.strictEqual(tokyoCheck.dtfLocale, 'ja-JP');
  assert(tokyoCheck.numFmtArrayLocale.startsWith('de'), 'Intl array locales must not be clobbered');
  assert.strictEqual(tokyoCheck.numFmtUndefLocale, 'ja-JP');
  assert(tokyoCheck.rtfLocale.startsWith('ja'));
  assert(tokyoCheck.pluralLocale.startsWith('ja'));
  assert.strictEqual(tokyoCheck.navLang, 'ja-JP');
  assert.deepStrictEqual(Array.from(tokyoCheck.navLangs), ['ja-JP', 'ja', 'en-US', 'en']);
  assert(!tokyoCheck.rawCanvasInternal.includes('PingFang SC'), 'canvas backend must receive masked font');
  assert(!/geomirror/i.test(tokyoCheck.rawCanvasInternal), 'masked font token must not mention geomirror');
  assert(tokyoCheck.readbackCanvas.includes('PingFang SC'), 'ctx.font getter must transparently restore original family');
  assert(tokyoCheck.rawStyleCssText.includes('url(/WPS_logo.png)'), 'non-font CSS must not be mutated');
  assert(!tokyoCheck.rawStyleCssText.includes('Microsoft YaHei'), 'CSS font-family must be masked');
  assert(!tokyoCheck.sheetRule.includes('MiSans'), 'CSSStyleSheet.insertRule must mask blocked fonts');
  assert.strictEqual(tokyoCheck.fontCheckBlocked, false);
  assert.strictEqual(tokyoCheck.fontCheckLinuxBlocked, false);
  assert.strictEqual(tokyoCheck.fontLoadBlockedLen, 0);
  assert.strictEqual(tokyoCheck.fontCheckAllowed, true);
  assert.deepStrictEqual(Array.from(tokyoCheck.localFontFamilies), ['Arial']);
  assert.strictEqual(tokyoCheck.permState, 'granted');
  assert.strictEqual(tokyoCheck.permInstanceOf, true);

  // 3b. Verify synchronous about:blank iframe realm patching + cross-realm toString
  const childRealm = vm.createContext({
    navigator: { language: 'zh-CN', languages: ['zh-CN', 'zh'] },
  });
  context.__testChildRealm = vm.runInContext('this.window = globalThis; this.self = globalThis; globalThis;', childRealm);
  const iframeCheck = vm.runInContext(`(() => {
    const iframe = new HTMLIFrameElement(window.__testChildRealm);
    const cw = iframe.contentWindow;
    return {
      tz: cw.Intl.DateTimeFormat().resolvedOptions().timeZone,
      offset: new cw.Date('2026-06-15T00:00:00Z').getTimezoneOffset(),
      lang: cw.navigator.language,
      crossRealmToString: cw.Function.prototype.toString.call(Date.prototype.getTimezoneOffset),
    };
  })()`, context);
  assert.strictEqual(iframeCheck.tz, 'Asia/Tokyo');
  assert.strictEqual(iframeCheck.offset, -540);
  assert.strictEqual(iframeCheck.lang, 'ja-JP');
  assert.strictEqual(iframeCheck.crossRealmToString, 'function getTimezoneOffset() { [native code] }');

  // 4. Turning off location spoof (enabled: false) restores real geolocation
  //    and real permission status without disabling timezone/language spoofing.
  deliverBridgePayload({
    enabled: false,
    lat: 35.6895,
    lon: 139.6917,
    timezone: 'Asia/Tokyo',
    tzEnabled: true,
    langEnabled: true,
    fontEnabled: true,
    locale: 'ja-JP',
    languages: ['ja-JP', 'ja'],
  });

  const disabledGeo = await vm.runInContext(`(async () => {
    const perm = await navigator.permissions.query({ name: 'geolocation' });
    const wid = navigator.geolocation.watchPosition(() => {});
    navigator.geolocation.clearWatch(wid);
    return {
      permState: perm.state,
      realWatches: navigator.geolocation.realWatches,
      realClears: navigator.geolocation.realClears,
      tzStillActive: Intl.DateTimeFormat().resolvedOptions().timeZone,
      langStillActive: navigator.language,
    };
  })()`, context);

  assert.strictEqual(disabledGeo.permState, 'prompt');
  assert.strictEqual(disabledGeo.realWatches, 1);
  assert.strictEqual(disabledGeo.realClears, 1);
  assert.strictEqual(disabledGeo.tzStillActive, 'Asia/Tokyo');
  assert.strictEqual(disabledGeo.langStillActive, 'ja-JP');

  console.log('PASS all stealth, Date consistency, Intl, font mask, and toggle smoke checks');
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
