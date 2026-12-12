"use strict";

const statusLine = document.getElementById("status");
const workspace = document.getElementById("workspace");
const nav = document.querySelector("nav");
let generation = 0;

async function refresh() {
  const request = ++generation;
  workspace.replaceChildren();
  nav.hidden = true;
  statusLine.textContent = "Для входа выберите аккаунт Chineasy.";
  if (!Account.user()) return;
  try {
    await Account.api("GET", "/admin/v1/session");
    if (request !== generation) return;
    statusLine.textContent = "Административный доступ подтверждён.";
  } catch (error) {
    if (request === generation) statusLine.textContent = error.status === 403
      ? "У аккаунта нет административных прав." : "Не удалось проверить сессию. Обновите страницу для повторной попытки.";
  }
}
Account.onChange(refresh);
refresh();
