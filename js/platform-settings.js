(function () {
  if (!window.Account) return;
  Account.api("GET", "/platform/settings", {}, {token:null}).then(function (value) {
    if (value.basicAnalytics === true) window.ChineasyAnalytics?.basic();
    if (!value.announcement && !value.maintenance) return;
    const message = document.createElement("aside");
    message.setAttribute("role", "status");
    message.textContent = [value.maintenance ? "Платформа на обслуживании. Сохранение временно ограничено." : "", value.announcement].filter(Boolean).join(" ");
    document.querySelector(".site-header")?.after(message);
  }).catch(function () {});
})();
