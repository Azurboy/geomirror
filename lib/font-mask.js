/* GeoMirror — font fingerprint helpers.
 *
 * Chinese system, CJK (Linux/Windows/macOS), and vendor fonts are strong
 * regional signals. This module identifies the families commonly used by
 * canvas/DOM/CSSOM/FontFaceSet/LocalFont probes and rewrites them to a
 * randomized unavailable family token (containing no identifying extension name).
 */
(function () {
  'use strict';
  const root = (typeof self !== 'undefined') ? self
             : (typeof globalThis !== 'undefined') ? globalThis
             : (typeof global !== 'undefined') ? global : this;

  // Randomized per-document unavailable font token (no static signature).
  const MASKED_FAMILY = '__f' + Math.random().toString(36).slice(2, 10) + '__';

  const BLOCKED_FONT_FAMILIES = [
    // macOS Chinese fonts (SC & TC)
    'PingFang SC', 'PingFang TC', 'PingFang HK',
    'Hiragino Sans GB', 'STHeiti', 'STSong', 'STKaiti', 'STFangsong',
    'STXihei', 'STZhongsong', 'STLiti', 'STXingkai', 'STXinwei', 'STHupo', 'STCaiyun',
    'Heiti SC', 'Heiti TC', 'Songti SC', 'Songti TC',
    'Kaiti SC', 'Kaiti TC', 'Yuanti SC', 'Yuanti TC',
    'Baoli SC', 'Hannotate SC', 'HanziPen SC', 'Lantinghei SC',
    'Libian SC', 'LingWai SC', 'Wawati SC', 'Weibei SC', 'Xingkai SC', 'Yuppy SC',
    'BiauKai',

    // Windows Chinese fonts (SC & TC)
    'Microsoft YaHei UI', 'Microsoft YaHei',
    'Microsoft JhengHei UI', 'Microsoft JhengHei',
    'SimSun-ExtB', 'SimSun', 'NSimSun', 'SimHei',
    'KaiTi_GB2312', 'FangSong_GB2312', 'KaiTi', 'FangSong', 'DengXian',
    'YouYuan', 'LiSu',
    'PMingLiU-ExtB', 'PMingLiU', 'MingLiU_HKSCS', 'MingLiU-ExtB', 'MingLiU', 'DFKai-SB',

    // Linux & Cross-platform CJK Chinese fonts
    'Noto Sans CJK SC', 'Noto Serif CJK SC', 'Noto Sans Mono CJK SC',
    'Noto Sans CJK TC', 'Noto Serif CJK TC', 'Noto Sans Mono CJK TC',
    'Noto Sans CJK HK', 'Noto Serif CJK HK',
    'Noto Sans SC', 'Noto Serif SC', 'Noto Sans TC', 'Noto Serif TC', 'Noto Sans HK', 'Noto Serif HK',
    'Source Han Sans CN', 'Source Han Sans SC', 'Source Han Serif CN', 'Source Han Serif SC',
    'Source Han Sans TW', 'Source Han Sans TC', 'Source Han Sans HK',
    'Source Han Serif TW', 'Source Han Serif TC', 'Source Han Serif HK',
    'WenQuanYi Micro Hei Mono', 'WenQuanYi Micro Hei',
    'WenQuanYi Zen Hei Sharp', 'WenQuanYi Zen Hei Mono', 'WenQuanYi Zen Hei',
    'WenQuanYi Bitmap Song',
    'AR PL UMing CN', 'AR PL UKai CN', 'AR PL UMing TW', 'AR PL UKai TW',
    'AR PL UMing HK', 'AR PL UKai HK', 'AR PL SungtiL GB', 'AR PL KaitiM GB',
    'Droid Sans Fallback',
    'Sarasa Gothic SC', 'Sarasa Mono SC', 'Sarasa UI SC', 'LXGW WenKai',

    // Chinese device / software vendor fonts
    'MiSans VF', 'MiSans', 'MI Lan Pro', 'MIUI',
    'HarmonyOS Sans SC', 'HarmonyOS Sans TC', 'HarmonyOS Sans',
    'Huawei Sans', 'HONOR Sans CN', 'HONOR Sans',
    'OPPO Sans', 'vivo Sans',
    'Alibaba PuHuiTi', 'Alibaba Sans', 'DingTalk JinBuTi', 'Douyin Sans',
    'TencentSans', 'Smiley Sans',
    'HYQiHei', 'HYZhengYuan', 'HYYaKuHei', 'HYZhongSong', 'HYRunYuan',
    'FZLanTingHeiS-R-GB', 'FZLanTingHeiS', 'FZLTHJW',
    'FZShuSong-Z01S', 'FZKai-Z03S', 'FZHei-B01S', 'FZFangSong-Z02S',
    'FZYaoti', 'FZShuTi', 'FounderType', 'WPS Office',

    // Localized Chinese font names
    '微软雅黑', '微软正黑体', '宋体', '新宋体', '黑体', '楷体', '仿宋', '等线',
    '幼圆', '隶书', '苹方', '冬青黑体', '华文黑体', '华文宋体', '华文楷体',
    '华文仿宋', '华文细黑', '华文中宋', '思源黑体', '思源宋体',
    '文泉驿微米黑', '文泉驿正黑', '阿里巴巴普惠体', '钉钉进步体', '鸿蒙黑体', '得意黑',
    '方正兰亭黑', '方正黑体', '方正书宋', '方正仿宋', '方正楷体', '方正小标宋',
  ].sort((a, b) => b.length - a.length);

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  const exactReplacePattern = new RegExp(
    `(^|[\\s'",;:])(${BLOCKED_FONT_FAMILIES.map(escapeRegExp).join('|')})(?=$|[\\s'",;:])`,
    'gi'
  );
  const exactTestPattern = new RegExp(
    `(?:^|[\\s'",;:])(?:${BLOCKED_FONT_FAMILIES.map(escapeRegExp).join('|')})(?=$|[\\s'",;:])`,
    'i'
  );
  const vendorReplacePattern =
    /(^|[\s'",;:])(FZ[A-Za-z0-9_-]+|Founder[A-Za-z0-9 _-]+|WPS[A-Za-z0-9 _-]+)(?=$|[\s'",;:])/gi;
  const vendorTestPattern =
    /(?:^|[\s'",;:])(?:FZ[A-Za-z0-9_-]+|Founder[A-Za-z0-9 _-]+|WPS[A-Za-z0-9 _-]+)(?=$|[\s'",;:])/i;

  function containsBlockedFont(fontSpec) {
    if (typeof fontSpec !== 'string') return false;
    return exactTestPattern.test(fontSpec) || vendorTestPattern.test(fontSpec);
  }

  function rewriteFontSpec(fontSpec) {
    if (typeof fontSpec !== 'string' || !containsBlockedFont(fontSpec)) return fontSpec;
    let rewritten = fontSpec.replace(exactReplacePattern, (_, prefix) => prefix + MASKED_FAMILY);
    rewritten = rewritten.replace(vendorReplacePattern, (_, prefix) => prefix + MASKED_FAMILY);
    return rewritten;
  }

  /**
   * Rewrite only `font` / `font-family` declarations inside a CSS text or rule
   * string, leaving unrelated declarations (e.g. URLs or content strings) intact.
   */
  function rewriteCssText(cssText) {
    if (typeof cssText !== 'string' || !containsBlockedFont(cssText)) return cssText;
    return cssText.replace(
      /(^|[;{\s])(font(?:-family)?\s*:\s*)([^;{}]+)/gi,
      (full, lead, prop, val) => {
        if (!containsBlockedFont(val)) return full;
        return lead + prop + rewriteFontSpec(val);
      }
    );
  }

  function isBlockedFamilyName(name) {
    if (typeof name !== 'string') return false;
    return containsBlockedFont(name.trim());
  }

  function isChineseProfile(locale, timeZone) {
    if (typeof locale === 'string' && /^zh(?:-|$)/i.test(locale)) return true;
    return /^(?:Asia\/(?:Shanghai|Urumqi|Hong_Kong|Macau|Taipei)|PRC|ROC)$/i.test(timeZone || '');
  }

  const Fonts = {
    MASKED_FAMILY,
    BLOCKED_FONT_FAMILIES,
    containsBlockedFont,
    rewriteFontSpec,
    rewriteCssText,
    isBlockedFamilyName,
    isChineseProfile,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Fonts;
  } else {
    // Ephemeral non-enumerable handoff to content-inject.js (deleted immediately
    // on startup before any page script executes).
    try {
      Object.defineProperty(root, '__fm_handoff_v1__', {
        value: Fonts,
        configurable: true,
        enumerable: false,
        writable: true,
      });
    } catch (_) {}
  }
})();
