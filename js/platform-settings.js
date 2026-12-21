(function () {
  if (!window.Account) return;
  Account.api("GET", "/platform/settings", {}, {token:null}).then(function (value) {
    const basic = value.basicAnalytics === true;
    const consentRequired = !basic && value.basicConsentRequired === true;
    const daily = consentRequired || (basic && value.dailyBrowsers === true);
    function showBasicStatus() {
      if (basic && !window.ChineasyAnalytics?.privacy()) {
        const description = document.querySelector(".privacy-banner p");
        if (description) description.prepend(daily ?
          "Открытия считаем без идентификаторов. Для подсчёта браузеров за сутки храним только дату. " : "Открытия и просмотры считаем без идентификаторов. ");
      }
      const status = document.querySelector("[data-basic-status]");
      if (status && consentRequired) status.textContent = "Открытия и браузеры за сутки учитываются только с согласия.";
      else if (status && daily) status.textContent = "Включены общий счётчик и суточный подсчёт браузеров.";
      else if (status) status.textContent = basic ? "Общий счётчик включён на сайте." : "Общий счётчик выключен на сайте.";
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded",showBasicStatus);
    else showBasicStatus();
    if (basic || consentRequired) window.ChineasyAnalytics?.basic(daily,consentRequired);
    if (!value.announcement && !value.maintenance) return;
    const message = document.createElement("aside");
    message.setAttribute("role", "status");
    message.textContent = [value.maintenance ? "Платформа на обслуживании. Сохранение временно ограничено." : "", value.announcement].filter(Boolean).join(" ");
    document.querySelector(".site-header")?.after(message);
  }).catch(function () {});
})();
