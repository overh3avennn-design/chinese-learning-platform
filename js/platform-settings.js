(function () {
  if (!window.Account) return;
  Account.api("GET", "/platform/settings", {}).then(function (value) {
    if (!value.announcement && !value.maintenance) return;
    const message = document.createElement("aside");
    message.setAttribute("role", "status");
    message.textContent = [value.maintenance ? "Платформа на обслуживании. Сохранение временно ограничено." : "", value.announcement].filter(Boolean).join(" ");
    document.querySelector(".site-header")?.after(message);
  }).catch(function () {});
})();
