/*
 * 15 言語の切り替え（文言は js/lang/<言語>.js）
 *  - HTML: data-i18n（テキスト）, data-i18n-html（HTML）, data-i18n-ph（placeholder）, data-i18n-aria（aria-label）
 *  - JS:   OtsuriI18n.t('key', { n: 3 })
 *  初期値: URL の ?lang= → 保存した設定 → 端末の言語（対応していなければ英語）
 *  アラビア語は右から左（dir="rtl"）
 */
(function () {
  'use strict';
  const DICT = window.OTSURI_LANG || {};
  // 言語の並び（切り替えメニューの順）
  const LANGS = ['ja', 'en', 'es', 'pt', 'de', 'fr', 'it', 'ko', 'zh-TW', 'id', 'ru', 'vi', 'tr', 'th', 'ar'].filter((l) => DICT[l]);
  const RTL = ['ar'];

  // 端末の言語コード（ja-JP, pt-BR, zh-Hant-TW, in など）を、このゲームの言語に合わせる
  function match(code) {
    if (!code) return null;
    const c = String(code).toLowerCase().replace('_', '-');
    if (c.startsWith('zh')) return /hant|tw|hk|mo/.test(c) ? 'zh-TW' : null;
    if (c.startsWith('in')) return 'id'; // 古い Android はインドネシア語を in と呼ぶ
    const base = c.split('-')[0];
    return LANGS.find((l) => l.toLowerCase() === c) || LANGS.find((l) => l === base) || null;
  }

  let lang = 'en';
  try {
    const q = match(new URLSearchParams(location.search).get('lang'));
    const saved = match(localStorage.getItem('otsuri-lang'));
    const device = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]).map(match).find(Boolean);
    lang = q || saved || device || 'en';
  } catch (e) { /* ignore */ }

  function t(key, params) {
    const d = DICT[lang] || {};
    let s = d[key] != null ? d[key] : DICT.en && DICT.en[key] != null ? DICT.en[key] : key;
    if (params) s = String(s).replace(/\{(\w+)\}/g, (m, k) => (params[k] != null ? params[k] : m));
    return s;
  }

  function apply() {
    document.documentElement.lang = lang;
    document.documentElement.dir = RTL.includes(lang) ? 'rtl' : 'ltr';
    document.title = t('appTitle');
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', t('description'));
    document.querySelectorAll('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n)));
    document.querySelectorAll('[data-i18n-html]').forEach((el) => (el.innerHTML = t(el.dataset.i18nHtml)));
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => el.setAttribute('placeholder', t(el.dataset.i18nPh)));
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
      el.setAttribute('title', t(el.dataset.i18nAria));
    });
  }

  function setLang(l) {
    lang = match(l) || 'en';
    try { localStorage.setItem('otsuri-lang', lang); } catch (e) { /* ignore */ }
    apply();
  }

  /** 金額の表示（日本語の円は「65円」、それ以外は「¥65」） */
  function money(cur, v) {
    if (lang !== 'ja' && cur.code === 'JPY') return '¥' + v.toLocaleString('en-US');
    return cur.format(v);
  }
  /** 硬貨の名前（その言語の呼び方） */
  function coinName(cur, v, fallback) {
    const c = (DICT[lang] && DICT[lang].coinNames) || (DICT.en && DICT.en.coinNames);
    return (c && c[cur.code] && c[cur.code][v]) || fallback;
  }
  /** 切り替えメニュー用: [コード, その言語での名前] */
  function list() {
    return LANGS.map((l) => [l, DICT[l].langName || l]);
  }

  window.OtsuriI18n = { t, apply, setLang, money, coinName, list, lang: () => lang, isRtl: () => RTL.includes(lang) };
})();
