"use strict";

const { createHmac, timingSafeEqual } = require("node:crypto");
const { badRequest, HttpError } = require("./errors");
const { inventory } = require("./admin-library");
const { materialForLink } = require("./admin-insights");

const DAY = 86400000;
const MOSCOW = 3 * 3600000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sources = ["direct","miniapp","telegram","search","social","other","unknown"];

const materials = new Map(inventory().map(item => [item.id,item.title]));
const sectionLabels = { "/":"Главная", "/library/":"Библиотека", "/dictionary/":"Словарь",
  "/flashcards/":"Карточки", "/assistant/":"AI-помощник", "/support/":"Контакты", "/support/contacts.html":"Контакты" };
const indexPath = require("node:path").join(__dirname,"analytics-pages.json");
const hasPageIndex = require("node:fs").existsSync(indexPath);
const pages = hasPageIndex ? {...require(indexPath),...sectionLabels} : sectionLabels;
const eventKinds = new Set(["page","presence","open_file","download_click","delivery","dictionary","cards","ai"]);
const sections = {home:"Главная",library:"Библиотека",dictionary:"Словарь",flashcards:"Карточки",assistant:"ИИ-помощник",support:"Поддержка"};
function summarizeBasic(rows) {
  const days = new Map(), totals = new Map();
  let openings = 0, views = 0;
  for (const {material} of rows) {
    const row = JSON.parse(material);
    const bucket = days.get(row.day) || {day:row.day,openings:0,views:0};
    bucket.views += row.views;
    bucket.openings += row.openings;
    if (row.browsers != null) bucket.browsers = (bucket.browsers || 0) + row.browsers;
    days.set(row.day,bucket);
    views += row.views;
    openings += row.openings;
    const label = sections[row.section];
    totals.set(label,(totals.get(label)||0)+row.views);
  }
  return {openings,views,sections:ranked(totals),series:[...days.values()].sort((a,b)=>a.day.localeCompare(b.day))};
}
const pseudonym = (key,type,value) => createHmac("sha256",key).update(type+":"+value).digest("hex");
const day = time => new Date(time + MOSCOW).toISOString().slice(0,10);

function date(value) {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value || "") ? Date.parse(value + "T00:00:00+03:00") : NaN;
  if (!Number.isFinite(ms) || day(ms) !== value) throw badRequest("invalid_range");
  return ms;
}
function period(query, now) {
  const name = query.period || String(query.days || 7);
  const today = date(day(now));
  if (name === "today") return {start:today,end:now,previousStart:today-DAY,previousEnd:now-DAY};
  if (name === "yesterday") return {start:today-DAY,end:today,previousStart:today-2*DAY,previousEnd:today-DAY};
  if (name === "all") return {start:0,end:now,previousStart:null,previousEnd:null};
  const n = Number(name);
  if ([7,30,90].includes(n)) {
    const start = today - (n-1)*DAY;
    return {start,end:now,previousStart:start-n*DAY,previousEnd:now-n*DAY};
  }
  if (name === "custom") {
    const start = date(query.from), limit = date(query.to)+DAY;
    if (limit <= start || start > now) throw badRequest("invalid_range");
    const end = Math.min(now,limit), span = limit-start;
    return {start,end,previousStart:start-span,previousEnd:end-span};
  }
  throw badRequest("invalid_range");
}

function pagePath(input) {
  if (typeof input !== "string" || input.length > 150) return "";
  const path = input.replace(/index\.html$/,"").replace(/\/{2,}/g,"/");
  return Object.hasOwn(pages,path) || !hasPageIndex && /^\/library\/(?:[a-z0-9-]+\/)*(?:[a-z0-9-]+\.html)?$/.test(path) ? path : "";
}
function visitorSubject(visitor,secret) {
  if (typeof visitor !== "string" || !UUID.test(visitor)) throw badRequest("invalid_visitor");
  return pseudonym(secret,"visitor",visitor);
}
const consentVersion = "2026-12-20";
function event(body, secret, entered, now = Date.now()) {
  if (!Number.isSafeInteger(body.consentAt)) throw badRequest("invalid_consent");
  const until = new Date(body.consentAt);
  until.setUTCFullYear(until.getUTCFullYear()+1);
  if (until.getUTCMonth() !== new Date(body.consentAt).getUTCMonth()) until.setUTCDate(0);
  if (body.consentVersion !== consentVersion ||
      body.consentAt > now+300000 || !(+until > now)) throw badRequest("invalid_consent");
  if (body.consent !== true || ![body.event,body.visitor,body.visit].every(value=>typeof value==="string" && UUID.test(value)) || !eventKinds.has(body.kind)) throw badRequest("invalid_event");
  const path = pagePath(body.page);
  if (!path) throw badRequest("invalid_event");
  const source = sources.includes(body.source) ? body.source : "unknown";
  const media = ["open_file","download_click","delivery"].includes(body.kind);
  const material = media ? (materials.has(body.material) ? body.material : materialForLink(body.href)) : "";
  if (media && !material) throw badRequest("invalid_material");

  return {id:body.event,kind:"aud_" + body.kind,subject:visitorSubject(body.visitor,secret),
    data:JSON.stringify({visit:pseudonym(secret,"visit",body.visitor+":"+body.visit),entered,path,material,
      source,miniapp:body.miniapp===true,link:body.link==="telegram-bot" ? "telegram-bot" : "",
      consentVersion:body.consentVersion,consentAt:body.consentAt,opening:body.kind==="page" && body.opening===true,
      first:body.newVisitor===true})};
}
function botEvent(body, provided, secret, hashKey) {
  if (typeof secret !== "string" || secret.length < 32 || typeof provided !== "string" ||
      !timingSafeEqual(Buffer.from(pseudonym(secret,"service",provided)),Buffer.from(pseudonym(secret,"service",secret))))
    throw new HttpError(403,"service_denied");
  if (!Number.isSafeInteger(body.update) || body.update<0) throw badRequest("invalid_event");
  return {id:pseudonym(hashKey,"telegram-update",body.update),kind:"aud_bot",subject:"",data:"{}"};
}

function parse(row) {
  try {
    const time = Date.parse(row.recorded);
    const data = JSON.parse(row.material);
    return Number.isFinite(time) ? {...data,time,kind:row.kind,subject:row.subject} : null;
  } catch { return null; }
}
const unique = (rows,key) => new Set(rows.filter(row=>row[key]).map(row=>row[key])).size;
const tally = (map,key) => { if (key) map.set(key,(map.get(key)||0)+1); };
function ranked(map, labels) {
  return [...map].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])).slice(0,20)
    .map(([key,total])=>({label:labels?.get(key) || key,total}));
}

function aggregate(rows, range, counts, now, firstObservation) {
  const all = rows.map(parse).filter(Boolean).sort((a,b)=>a.time-b.time);
  const start = Math.max(range.start, firstObservation ? Date.parse(firstObservation) : range.start);
  const current = all.filter(r=>r.time>=range.start && r.time<range.end);
  const previous = all.filter(r=>range.previousStart!==null && r.time>=range.previousStart && r.time<range.previousEnd);
  const measured = current.filter(r=>r.subject);
  const currentPages = measured.filter(r=>r.kind==="aud_page");
  const sectionCounts = new Map();
  const currentVisits = new Map(), profiles = new Map(), durations = new Map(), earliestVisit = new Map(), byDay = new Map();
  const sourceCounts = new Map(), linkCounts = new Map(), pageCounts = new Map(), materialCounts = new Map(), actions = new Map();
  for (const row of all) if (row.visit && !earliestVisit.has(row.visit)) earliestVisit.set(row.visit,row);
  for (const row of measured) {
    const profile = profiles.get(row.subject) || {entered:false,first:false};
    profile.entered ||= row.entered;
    profile.first ||= row.first;
    profiles.set(row.subject,profile);
    if (row.visit && !currentVisits.has(row.visit)) currentVisits.set(row.visit,earliestVisit.get(row.visit) || row);
    if (row.visit) {
      const span = durations.get(row.visit) || {start:row.time,end:row.time};
      span.end = row.time;
      durations.set(row.visit,span);
    }
    const key = day(row.time);
    if (!byDay.has(key)) byDay.set(key,{subjects:new Set(),visits:new Set(),views:0});
    const bucket = byDay.get(key);
    bucket.subjects.add(row.subject);
    bucket.visits.add(row.visit);
    if (row.kind==="aud_page") {
      bucket.views++;
      tally(sectionCounts,sections[row.path.split("/")[1] || "home"]);
      tally(pageCounts,pages[row.path] || row.path);
    }
    if (row.kind !== "aud_delivery") tally(materialCounts,row.material);
    tally(actions,row.kind.replace("aud_",""));
  }
  for (const row of currentVisits.values()) {
    tally(sourceCounts,row.source);
    if (row.link === "telegram-bot") tally(linkCounts,row.link);
  }
  const visitors = profiles.size;
  const entered = [...profiles.values()].filter(p=>p.entered).length;
  const fresh = [...profiles.values()].filter(p=>p.first).length;
  const series = [];
  if (firstObservation) for (let t=date(day(Math.max(start,now-90*DAY))); t<range.end; t+=DAY) {
    const key=day(t), b=byDay.get(key);
    series.push({day:key,visitors:b?.subjects.size || 0,visits:b?.visits.size || 0,views:b?.views || 0});
  }
  const measuredWindow = span => unique(measured.filter(row=>row.time>=range.end-span),"subject");
  const available = Boolean(firstObservation && Date.parse(firstObservation)<range.end && range.end > now-90*DAY);
  const comparable = available && range.previousStart!==null && Date.parse(firstObservation)<=range.previousStart &&
    range.previousStart>=now-90*DAY;
  return {range,started:firstObservation || null,available,partial:available && range.start!==0 && range.start<start,
    now:unique(all.filter(r=>r.time>=now-300000 && r.time<=now),"subject"),
    openings:currentPages.filter(row=>row.opening).length,sections:ranked(sectionCounts),
    totals:{visitors,visits:currentVisits.size,views:currentPages.length,registrations:counts.registrations},
    previous:{visitors:comparable ? unique(previous,"subject") : null,visits:comparable ? unique(previous,"visit") : null,
      views:comparable ? previous.filter(r=>r.kind==="aud_page").length : null,registrations:counts.previous},
    series,audience:{guests:visitors-entered,entered,fresh,returning:visitors-fresh,
      day:measuredWindow(DAY),week:measuredWindow(7*DAY),month:measuredWindow(30*DAY),
      average:durations.size ? Math.round([...durations.values()].reduce((sum,s)=>sum+(s.end-s.start)/1000,0)/durations.size) : null},
    sources:sources.map(key=>({key,total:sourceCounts.get(key)||0})),links:ranked(linkCounts),
    telegram:{starts:current.filter(r=>r.kind==="aud_bot").length,opens:[...currentVisits.values()].filter(r=>r.miniapp).length,
      links:[...currentVisits.values()].filter(r=>r.source==="telegram" || r.campaign?.[0]==="telegram" || r.link==="telegram-bot").length,
      visitors:unique(measured.filter(r=>r.miniapp),"subject")},
    pages:ranked(pageCounts),materials:ranked(materialCounts,materials),actions:Object.fromEntries(actions)};
}

module.exports = { consentVersion, visitorSubject, day, sections, summarizeBasic, event, botEvent, period, aggregate, pagePath, DAY };
