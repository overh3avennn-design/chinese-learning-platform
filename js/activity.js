/* Общий выбор для баннера и меню. Старая отметка yes не заменяет новое согласие. */
(function () {
  "use strict";
  if (window.ChineasyAnalytics || /(?:^|\/)admin(?:\/|$)/.test(location.pathname)) return;
  const root = new URL(window.SITE_ROOT || "./",location.href);
  const page = "/" + location.pathname.slice(root.pathname.length).replace(/index\.html$/,"");
  const consentKey = "chineasy-analytics-consent";
  const visitorKey = "chineasy-analytics-visitor";
  const visitKey = "chineasy-analytics-visit";
  const timeout = 30 * 60000;
  let lastInteraction = Date.now();
  let viewSent = false;
  const privacy = () => navigator.doNotTrack === "1" || navigator.globalPrivacyControl === true;
  const version = "2026-12-20";
  let banner, expiryTimer, basicAllowed = false, basicSent = false;
  function expires(at) {
    const end = new Date(at);
    end.setUTCFullYear(end.getUTCFullYear()+1);
    if (end.getUTCMonth() !== new Date(at).getUTCMonth()) end.setUTCDate(0);
    return +end;
  }
  let deniedInMemory = false;
  function decision() {
    if (deniedInMemory) return null;
    try {
      const d = JSON.parse(localStorage.getItem(consentKey));
      if (d?.version === version && typeof d.allowed === "boolean" &&
          Number.isSafeInteger(d.at) && d.at <= Date.now() && expires(d.at) > Date.now()) return d;
    } catch {}
    return null;
  }
  function clearIds() {
    try {
      localStorage.removeItem(visitorKey);
      localStorage.removeItem(visitKey);
    } catch {}
    viewSent = false;
  }
  function enabled() {
    return !privacy() && decision()?.allowed === true;
  }
  function attribution() {
    const params = new URLSearchParams(location.search);
    const token = key => (params.get(key) || "").toLowerCase().match(/^[a-z0-9][a-z0-9_-]{0,47}$/)?.[0] || "";
    const utmSource = token("utm_source"), utmMedium = token("utm_medium");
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
    return {source,miniapp,link:link === "telegram-bot" ? link : ""};
  }
  function opening() {
    try { return !document.referrer || new URL(document.referrer).origin !== location.origin; }
    catch { return true; }
  }
  let countDailyBrowsers = false, basicConsentRequired = true;
  function mayCountBasic() {
    return basicConsentRequired ? enabled() : !privacy();
  }
  // Одна дата на профиль. Транзакция сериализует проверку и запись между вкладками.
  function firstToday() {
    return new Promise(resolve=>{
      const request = indexedDB.open("chineasy-basic",1);
      request.onupgradeneeded = ()=>request.result.createObjectStore("counter");
      request.onerror = request.onblocked = ()=>resolve(undefined);
      request.onsuccess = ()=>{
        const db = request.result;
        try {
          if (!mayCountBasic()) return resolve(undefined);
          const tx = db.transaction("counter","readwrite");
          const store = tx.objectStore("counter");
          const read = store.get("day");
          let first;
          read.onsuccess = ()=>{
            const day = new Date(Date.now()+3*3600000).toISOString().slice(0,10);
            first = read.result !== day;
            if (first) store.put(day,"day");
          };
          tx.oncomplete = ()=>resolve(first);
          tx.onabort = ()=>resolve(undefined);
        } catch { resolve(undefined); }
        finally { db.close(); }
      };
    });
  }
  function basicView() {
    if (!basicAllowed || basicSent || !mayCountBasic() || document.hidden || !window.Account) return;
    const section = page.split("/")[1];
    if (!["","library","dictionary","flashcards","assistant","support"].includes(section)) return;
    basicSent = true;
    const body = {section:section || "home",opening:opening()};
    function send() {
      if (!mayCountBasic()) return;
      if (basicConsentRequired) Object.assign(body,{consent:true,consentVersion:version});
      Account.api("POST","/activity/basic",body,{token:null,keepalive:true}).catch(()=>{});
    }
    if (!countDailyBrowsers) return send();
    firstToday().then(first=>{
      if (typeof first === "boolean") body.firstToday = first;
      send();
    },send);
  }
  function payload(kind, extra = {}) {
    const d = decision();
    if (!d?.allowed || privacy() || !window.Account) return null;
    try {
      const now = Date.now();
      let visitor = localStorage.getItem(visitorKey);
      const newVisitor = !visitor;
      if (!visitor) { visitor = crypto.randomUUID(); localStorage.setItem(visitorKey,visitor); }
      let visit = JSON.parse(localStorage.getItem(visitKey) || "null");
      if (!visit || now - visit.last >= timeout) visit = { id:crypto.randomUUID(), attributes:attribution() };
      visit.last = now;
      localStorage.setItem(visitKey,JSON.stringify(visit));
      return {...extra,...visit.attributes,consent:true,consentVersion:version,consentAt:d.at,
        event:crypto.randomUUID(),kind,visitor,visit:visit.id,page,newVisitor,opening:kind==="page" && opening()};
    } catch { return null; }
  }
  function record(kind,extra) {
    const body = payload(kind,extra);
    if (!body) return false;
    Account.api("POST","/activity",body,{keepalive:true}).catch(() => {});
    return true;
  }
  function view() {
    basicView();
    if (!viewSent && enabled() && !document.hidden) viewSent = record("page");
  }
  function refresh() {
    clearTimeout(expiryTimer);
    const d = decision();
    if (!enabled()) clearIds();
    if (d) expiryTimer = setTimeout(refresh,Math.min(2147483647,expires(d.at)-Date.now()+1));
    document.querySelectorAll("[data-analytics-choice]").forEach(input=>{
      input.checked = enabled();
      input.disabled = privacy();
    });
    if (banner) {
      banner.hidden = !!d || privacy();
      banner.querySelector("[data-allow]").disabled = privacy();
      banner.querySelector("strong").textContent = privacy() ? "Аналитика отключена браузером" :
        enabled() ? "Аналитика включена" : d ? "Только необходимые" : "Cookies и данные браузера";
    }
    view();
  }
  function setConsent(value) {
    const allowed = value === true && !privacy();
    // Отзыв не создаёт событий. Отправляем запрос удаления без пропуска аккаунта.
    if (!allowed && decision()?.allowed && window.Account) {
      try {
        const visitor = localStorage.getItem(visitorKey);
        if (visitor) Account.api("POST","/privacy/withdraw",{visitor},{token:null,keepalive:true})
          .catch(()=>{
            const notice = document.createElement("p");
            notice.setAttribute("role","alert");
            notice.textContent = "Расширенный сбор отключён. Удаление прежней статистики не подтверждено. Обратитесь через раздел контактов.";
            document.querySelector(".privacy-links")?.append(notice);
          });
      } catch {}
    }
    try {
      localStorage.setItem(consentKey,JSON.stringify({version,allowed,at:Date.now()}));
      deniedInMemory = false;
    } catch {
      deniedInMemory = true;
      try { localStorage.removeItem(consentKey); } catch {}
      clearIds();
      if (banner) {
        banner.hidden = false;
        banner.querySelector("strong").textContent = "Не удалось сохранить выбор в браузере";
      }
      return;
    }
    refresh();
  }
  function init() {
    const footer = document.querySelector(".site-footer") || document.body.appendChild(document.createElement("footer"));
    footer.classList.add("site-footer");
    const nav = document.createElement("nav");
    nav.className = "privacy-links";
    nav.setAttribute("aria-label","Документы и настройки");
    function link(name,label) {
      const a = document.createElement("a");
      a.href = new URL("support/"+name+".html",root);
      a.textContent = label;
      return a;
    }
    const settings = document.createElement("button");
    settings.type = "button";
    settings.textContent = "Настройки конфиденциальности";
    nav.append(link("privacy","Политика конфиденциальности"),link("terms","Условия использования"),
      link("cookies","Политика cookies"),link("consent","Согласие на обработку данных"),settings);
    footer.append(nav);
    banner = document.createElement("aside");
    banner.className = "privacy-banner";
    banner.setAttribute("aria-label","Настройки конфиденциальности");
    banner.innerHTML = '<div><strong></strong><p></p></div><div class="privacy-actions"><button type="button" data-allow>Принять все</button><button type="button">Только необходимые</button></div>';
    banner.querySelector("p").append("Храним настройки и прогресс. С вашего ",
      link("consent","согласия")," считаем посещения по случайному коду браузера. ",
      link("privacy","Конфиденциальность")," · ",link("cookies","О cookies"));
    const [yes,no] = banner.querySelectorAll("button");
    yes.onclick = ()=>setConsent(true);
    no.onclick = ()=>setConsent(false);
    settings.onclick = ()=>{
      refresh();
      banner.hidden = false;
      no.focus({preventScroll:true});
    };
    banner.onkeydown = e=>{
      if (e.key==="Escape" && (decision() || privacy())) {
        banner.hidden = true;
        settings.focus();
      }
    };
    document.body.append(banner);
    const reserve = document.createElement("div");
    reserve.setAttribute("aria-hidden","true");
    footer.after(reserve);
    if (window.ResizeObserver) new ResizeObserver(()=>{ reserve.style.height = banner.offsetHeight+"px"; }).observe(banner);
    refresh();
  }
  window.ChineasyAnalytics = { enabled,record,payload,setConsent,privacy,
    basic(daily, consentRequired) {
      basicAllowed = true;
      basicConsentRequired = consentRequired !== false;
      countDailyBrowsers = daily === true;
      basicView();
    }
  };
  let signedIn = !!window.Account?.user();
  window.Account?.onChange(()=>{
    if (viewSent && !document.hidden && Account.user() && !signedIn) record("presence");
    else view();
    signedIn = !!Account.user();
  });
  window.addEventListener("storage",e=>{ if (!e.key || e.key===consentKey) refresh(); });
  window.addEventListener("pageshow",refresh);
  if (document.readyState==="loading") document.addEventListener("DOMContentLoaded",init);
  else init();
  document.addEventListener("visibilitychange",() => { if (!document.hidden) { lastInteraction = Date.now(); refresh(); } });
  for (const event of ["pointerdown","keydown","scroll"]) {
    document.addEventListener(event,() => { lastInteraction = Date.now(); },{passive:true});
  }
  window.setInterval(() => {
    if (viewSent && !document.hidden && Date.now()-lastInteraction < 240000) record("presence");
  },240000);
  document.addEventListener("click",event => {
    const link = event.target.closest?.("a[href]");
    if (!link || !enabled()) return;
    let url;
    try { url = new URL(link.href,location.href); } catch { return; }
    if (url.origin !== "https://storage.yandexcloud.net" || !url.pathname.startsWith("/chineasy-public/")) return;
    const download = link.hasAttribute("download") || /^attachment/i.test(url.searchParams.get("response-content-disposition") || "");
    record(download ? "download_click" : "open_file",{href:url.origin+url.pathname});
  });
})();
