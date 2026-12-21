"use strict";
const { HttpError, badRequest } = require("./errors");
const reasons = ["incorrect", "spam", "inappropriate"];
async function deckRoute(req, store, actor, limits, publishers, readJson) {
  const view = await store.getConfig("deck_visibility", []);
  const data = await store.publicCards(publishers, { ...limits, moderationKeys: true });
  const publicDecks = [...data.decks, ...(data.catalog || [])];
  const exists = key => publicDecks.some(deck => deck.moderationKey === key);
  if (req.path === "/reports" && req.method === "POST") {
    const { key, reason } = readJson(req);
    if (!exists(key) || view.value.includes(key)) throw new HttpError(404, "not_found");
    if (!reasons.includes(reason)) throw badRequest("invalid_reason");
    return store.reportDeck(key, actor, reason);
  }
  if (req.method === "GET") return { revision: view.revision,
    decks: publicDecks.map(d => ({ title: d.title, key: d.moderationKey, count: d.words.length, hidden: view.value.includes(d.moderationKey) })),
    reports: await store.deckReports() };
  if (req.method !== "PUT") throw new HttpError(405, "method_not_allowed");
  const body = readJson(req);
  if (body.resolve === true) {
    if (typeof body.key !== "string" || !/^[a-f0-9]{64}$/.test(body.key)) throw badRequest("invalid_decision");
    return store.resolveDeckReports(body.key,actor);
  }
  const { key, hidden, revision } = body;
  if (!exists(key) || typeof hidden !== "boolean" || !Number.isSafeInteger(revision)) throw badRequest("invalid_decision");
  const next = new Set(view.value);
  if (hidden) next.add(key); else next.delete(key);
  return store.saveConfig("deck_visibility", [...next], revision, actor);
}
function filterDecks(data, hidden) {
  const excluded = new Set(hidden);
  const decks = data.decks.filter(d => !excluded.has(d.moderationKey));
  const kept = new Set(decks.map(d => d.id));
  const folders = data.folders.map(f => ({ ...f, decks: f.decks.filter(id => kept.has(id)) })).filter(f => f.decks.length);
  const out = { decks, folders };
  if (data.catalog) out.catalog = data.catalog.filter(d => !excluded.has(d.moderationKey)).map(({author, ...deck}) => deck);
  return out;
}
module.exports = { deckRoute, filterDecks };
