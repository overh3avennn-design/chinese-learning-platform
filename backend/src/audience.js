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
const safeToken = value => typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(value) ? value : "";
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
function event(body, secret, entered) {
  if (body.consent !== true || !UUID.test(body.event || "") || !UUID.test(body.visitor || "") ||
      !UUID.test(body.visit || "") || !eventKinds.has(body.kind)) throw badRequest("invalid_event");
  const path = pagePath(body.page);
  if (!path) throw badRequest("invalid_event");
  const source = sources.includes(body.source) ? body.source : "unknown";
  const media = ["open_file","download_click","delivery"].includes(body.kind);
  const material = media ? (materials.has(body.material) ? body.material : materialForLink(body.href)) : "";
  if (media && !material) throw badRequest("invalid_material");
  const campaign = [body.utmSource,body.utmMedium,body.utmCampaign].map(safeToken);
  return {id:body.event,kind:"aud_" + body.kind,subject:pseudonym(secret,"visitor",body.visitor),
    data:JSON.stringify({visit:pseudonym(secret,"visit",body.visitor+":"+body.visit),entered,path,material,
      source,miniapp:body.miniapp===true,campaign,link:safeToken(body.link),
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
  const currentVisits = new Map(), profiles = new Map(), durations = new Map(), earliestVisit = new Map(), byDay = new Map();
  const sourceCounts = new Map(), campaignCounts = new Map(), linkCounts = new Map(), pageCounts = new Map(), materialCounts = new Map(), actions = new Map();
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
      tally(pageCounts,pages[row.path] || row.path);
    }
    tally(materialCounts,row.material);
    tally(actions,row.kind.replace("aud_",""));
  }
  for (const row of currentVisits.values()) {
    tally(sourceCounts,row.source);
    if (row.campaign?.some(Boolean)) tally(campaignCounts,row.campaign.filter(Boolean).join(" / "));
    tally(linkCounts,row.link);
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
    totals:{visitors,visits:currentVisits.size,views:currentPages.length,registrations:counts.registrations},
    previous:{visitors:comparable ? unique(previous,"subject") : null,visits:comparable ? unique(previous,"visit") : null,
      views:comparable ? previous.filter(r=>r.kind==="aud_page").length : null,registrations:counts.previous},
    series,audience:{guests:visitors-entered,entered,fresh,returning:visitors-fresh,
      day:measuredWindow(DAY),week:measuredWindow(7*DAY),month:measuredWindow(30*DAY),
      average:durations.size ? Math.round([...durations.values()].reduce((sum,s)=>sum+(s.end-s.start)/1000,0)/durations.size) : null},
    sources:sources.map(key=>({key,total:sourceCounts.get(key)||0})),campaigns:ranked(campaignCounts),links:ranked(linkCounts),
    telegram:{starts:current.filter(r=>r.kind==="aud_bot").length,opens:[...currentVisits.values()].filter(r=>r.miniapp).length,
      links:[...currentVisits.values()].filter(r=>r.source==="telegram" || r.campaign?.[0]==="telegram" || r.link==="telegram-bot").length,
      visitors:unique(measured.filter(r=>r.miniapp),"subject")},
    pages:ranked(pageCounts),materials:ranked(materialCounts,materials),actions:Object.fromEntries(actions)};
}

module.exports = { event, botEvent, period, aggregate, pagePath, DAY };
