/* Обезличенные события страниц. На сервер уходят только тип и ID события.
   Для ссылки хранилища передаётся путь без параметров подписи. */
(function () {
  if (!window.Account || !window.crypto?.randomUUID || navigator.doNotTrack === "1") return;
  function record(kind, href) {
    Account.api("POST", "/activity", { event: crypto.randomUUID(), kind, href }, { keepalive: true }).catch(function () {});
  }
  record("page");
  document.addEventListener("click", function (event) {
    const link = event.target.closest?.("a[href]");
    if (!link) return;
    const url = new URL(link.href, location.href);
    if (url.origin === "https://storage.yandexcloud.net" && url.pathname.startsWith("/chineasy-public/"))
      record("download_click", url.origin + url.pathname);
  });
})();
