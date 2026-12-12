/* Сбор включается через меню аккаунта. Идентификаторы случайны и живут
   только в хранилище браузера. Поисковые запросы и полный referrer не уходят. */
(function () {
  "use strict";
  if (!window.Account || !window.crypto?.randomUUID || /(?:^|\/)admin(?:\/|$)/.test(location.pathname)) return;
  const root = new URL(window.SITE_ROOT || "./",location.href);
  const page = "/" + location.pathname.slice(root.pathname.length).replace(/index\.html$/,"");
  const consentKey = "chineasy-analytics-consent";
  const visitorKey = "chineasy-analytics-visitor";
  const visitKey = "chineasy-analytics-visit";
  const timeout = 30 * 60000;
  let lastInteraction = Date.now();
  let viewSent = false;
  const privacy = () => navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true;
  function enabled() {
    try { return !privacy() && localStorage.getItem(consentKey) === "yes"; }
    catch { return false; }
  }
  function attribution() {
    const params = new URLSearchParams(location.search);
    const token = key => (params.get(key) || "").toLowerCase().match(/^[a-z0-9][a-z0-9_-]{0,47}$/)?.[0] || "";
    const utmSource = token("utm_source"), utmMedium = token("utm_medium"), utmCampaign = token("utm_campaign");
    const link = token("cl_link");
    const miniapp = Account.isMiniApp();
    let source = "direct";
    let host = "", internal = false;
    try {
      if (document.referrer) {
        const previous = new URL(document.referrer);
        host = previous.hostname; internal = previous.origin === location.origin;
      }
    } catch { source = "unknown"; }
    if (miniapp) source = "miniapp";
    else if (utmSource === "telegram" || /(^|\.)(t\.me|telegram\.org)$/.test(host)) source = "telegram";
    else if (/^(organic|search|cpc)$/.test(utmMedium) || /(^|\.)(google|yandex|bing|duckduckgo)\.[a-z.]+$/.test(host)) source = "search";
    else if (/^(social|social-network)$/.test(utmMedium) || /(^|\.)(vk\.com|facebook\.com|instagram\.com|tiktok\.com|x\.com|ok\.ru)$/.test(host)) source = "social";
    else if (host && !internal) source = "other";
    else if (utmSource || internal) source = "unknown";
    return {source,miniapp,utmSource,utmMedium,utmCampaign,link};
  }
  function payload(kind, extra = {}) {
    if (!enabled()) return null;
    try {
      const now = Date.now();
      let visitor = localStorage.getItem(visitorKey);
      const newVisitor = !visitor;
      if (!visitor) { visitor = crypto.randomUUID(); localStorage.setItem(visitorKey,visitor); }
      let visit = JSON.parse(localStorage.getItem(visitKey) || "null");
      if (!visit || now - visit.last >= timeout) visit = { id:crypto.randomUUID(), attributes:attribution() };
      visit.last = now;
      localStorage.setItem(visitKey,JSON.stringify(visit));
      return {...visit.attributes,consent:true,event:crypto.randomUUID(),kind,visitor,visit:visit.id,page,newVisitor,...extra};
    } catch { return null; }
  }
  function record(kind,extra) {
    const body = payload(kind,extra);
    if (body) Account.api("POST","/activity",body,{keepalive:true}).catch(() => {});
  }
  function view() {
    if (!viewSent && enabled() && !document.hidden) {
      viewSent = true;
      record("page");
    }
  }
  window.ChineasyAnalytics = { enabled,record,payload,
    setConsent(value) {
      try {
        localStorage.setItem(consentKey,value && !privacy() ? "yes" : "no");
        if (!value) {
          localStorage.removeItem(visitorKey);
          localStorage.removeItem(visitKey);
          viewSent = false;
        }
      } catch { return; }
      view();
    },
    privacy
  };
  if (Account.isMiniApp() && !Account.user()) Account.onChange(view);
  else view();
  document.addEventListener("visibilitychange",() => { if (!document.hidden) { lastInteraction = Date.now(); view(); } });
  for (const event of ["pointerdown","keydown","scroll"]) {
    document.addEventListener(event,() => { lastInteraction = Date.now(); },{passive:true});
  }
  window.setInterval(() => {
    if (viewSent && !document.hidden && Date.now()-lastInteraction < 240000) record("presence");
  },240000);
  document.addEventListener("click",event => {
    const link = event.target.closest?.("a[href]");
    if (!link || !enabled()) return;
    const url = new URL(link.href,location.href);
    if (url.origin !== "https://storage.yandexcloud.net" || !url.pathname.startsWith("/chineasy-public/")) return;
    const download = link.hasAttribute("download") || /^attachment/i.test(url.searchParams.get("response-content-disposition") || "");
    record(download ? "download_click" : "open_file",{href:url.origin+url.pathname});
  });
})();
