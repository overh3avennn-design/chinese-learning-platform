"use strict";

const { badRequest, HttpError } = require("./errors");
const { inventory, catalogVersion, sourceFor, emptyMaterial, patchFor, intakeOptions } = require("./admin-library");
const { managedFile } = require("./admin-files");
const { identityTicket } = require("./admin-ai");
const uploadId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const aiEndpoint = "https://chinese-ai.overh3avennn.workers.dev/internal/material-metadata";
const editable = ["title","description","author","category","subcategory","levels","standards","language","tags","source","cover"];
const sampleLimits = { title:500,author:500,description:1000,language:40,text:6000 };
const normalize = value => value.normalize("NFKC").replace(/\s+/gu," ").trim().toLowerCase();

function cleanEvidence(input) {
  const result = {};
  for (const [field, limit] of Object.entries(sampleLimits)) {
    const value = input?.[field];
    if (typeof value !== "string") continue;
    const clean = value.replace(/[\u0000-\u0008\u000b-\u001f<>]/gu," ").trim().slice(0,limit);
    if (clean) result[field] = clean;
  }
  if (/^[a-f0-9]{32}$/.test(input?.md5 || "")) result.md5 = input.md5;
  return result;
}

function duplicateOf(upload, drafts) {
  const records = new Map(inventory().map(row => [row.id,row]));
  for (const draft of drafts) {
    if (draft.base !== catalogVersion && !draft.patch.create) continue;
    const old = records.get(draft.id);
    // Keep published attachments visible to duplicate checking until a release applies.
    if (!old && draft.patch.create) records.set(draft.id,draft.patch.create);
    if (old && draft.patch.files) records.set(draft.id,{...old,files:[...old.files,...draft.patch.files]});
  }
  for (const row of records.values()) {
    if (row.id === upload.id || row.status === "archived") continue;
    if (row.files?.some(file => file.size === upload.size && (
      (file.checksum.algorithm === "sha256" && file.checksum.value === upload.sha256) ||
      (file.checksum.algorithm === "md5" && file.checksum.value === upload.evidence?.md5)
    ))) return row.title;
  }
  return "";
}

async function verified(id, actor, store) {
  if (!uploadId.test(id || "")) throw badRequest("invalid_upload_id");
  const upload = await store.getUpload(id);
  if (!upload || upload.actor !== actor) throw new HttpError(404,"upload_not_found");
  if (upload.state !== "verified") throw new HttpError(409,"verification_required");
  return upload;
}

function options(config) {
  return {...intakeOptions, externalAI:config.materialAI === true && Boolean(config.aiServiceKey)};
}

function localSuggestions(evidence) {
  const fields = Object.fromEntries(Object.entries(evidence).filter(([field]) =>
    ["title","author","description","language"].includes(field)));
  const text = Object.values(evidence).join(" ");
  const levels = [...text.matchAll(/\bHSK\s*[-–第]?\s*(7\s*[-–]\s*9|[1-9])(?!\d|\.\d)\s*(?:级|уровень)?/giu)]
    .map(match => "hsk-" + (/^[7-9]/.test(match[1]) ? "7-9" : match[1]));
  if (levels.length) fields.levels = [...new Set(levels)];
  const standards = [...text.matchAll(/\bHSK\s+(2\.0|3\.0)\b/giu)].map(match => match[1]);
  if (standards.length) fields.standards = [...new Set(standards)];
  return fields;
}

function modelSuggestions(raw, evidence) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.keys(raw).every(key => editable.includes(key)))
    throw new HttpError(422,"invalid_ai_metadata");
  const source = normalize(Object.values(evidence).join(" "));
  const selected = {};
  const validateOn = {...emptyMaterial("example",""), title:"Проверка"};
  for (const [key, proposal] of Object.entries(raw)) {
    if (!proposal || Array.isArray(proposal) || typeof proposal !== "object" ||
        Object.keys(proposal).length !== 2 || !Object.hasOwn(proposal,"value") ||
        typeof proposal.evidence !== "string" || proposal.evidence.trim().length < 3 || proposal.evidence.length > 240)
      throw new HttpError(422,"invalid_ai_metadata");
    if (!source.includes(normalize(proposal.evidence))) continue;
    const value = proposal.value;
    if (value === null || value === "" || (Array.isArray(value) && !value.length)) continue;
    if (["title","author","source"].includes(key) && (typeof value !== "string" || !source.includes(normalize(value)))) continue;
    if (["levels","standards"].includes(key) && (!Array.isArray(value) || !value.every(e => localSuggestions(evidence)[key]?.includes(e)))) continue;
    if (key === "category" && !Object.hasOwn(intakeOptions.categories,value)) continue;
    if (key === "cover" && !intakeOptions.covers.includes(value)) continue;
    try {
      Object.assign(selected,patchFor(validateOn,{[key]:value}));
    } catch { throw new HttpError(422,"invalid_ai_metadata"); }
  }
  if (!Object.hasOwn(intakeOptions.categories,selected.category) ||
      !intakeOptions.categories[selected.category].includes(selected.subcategory)) delete selected.subcategory;
  return selected;
}

async function analyze(body,actor,store,config,now) {
  const upload = await verified(body.id,actor,store);
  const evidence = cleanEvidence(upload.evidence);
  const duplicate = duplicateOf(upload,await store.releaseDrafts());
  const fields = localSuggestions(evidence);
  const hasText = Boolean(evidence.text || evidence.title || evidence.description || evidence.author);
  if (body.external !== true || duplicate || !hasText) return { fields, duplicate, hasText, providerUsed:false };
  if (!options(config).externalAI) throw new HttpError(403,"material_ai_disabled");
  const platform = await store.getConfig("platform",{ ai:true,maintenance:false });
  if (platform.value.ai === false || platform.value.maintenance) throw new HttpError(503,"ai_disabled");
  if (!uploadId.test(body.requestId || "")) throw badRequest("invalid_request_id");
  const { md5, ...document } = evidence;
  const response = await (config.materialFetch || fetch)(aiEndpoint,{
    method:"POST", headers:{"Content-Type":"application/json","Authorization":"Bearer " + config.aiServiceKey},
    redirect:"error", signal:AbortSignal.timeout(24000),
    body:JSON.stringify({task:"material-metadata",requestId:body.requestId,ticket:identityTicket(actor,config,now).token,
      data:{document,categories:intakeOptions.categories,covers:intakeOptions.covers}})
  }).catch(() => { throw new HttpError(502,"material_ai_failed"); });
  if (response.status === 409) throw new HttpError(409,"analysis_already_requested");
  if (!response.ok) throw new HttpError(response.status === 429 ? 429 : 502,"material_ai_failed");
  const result = await response.json().catch(() => null);
  const suggestions = modelSuggestions(result?.result,evidence);
  return {fields:{...fields,...suggestions},duplicate,hasText,providerUsed:true};
}

async function saveIntake(body,actor,role,store,now) {
  const upload = await verified(body.id,actor,store);
  const { access = "private", placement, fields, publish = false } = body;
  if (!["private","public"].includes(access) || typeof publish !== "boolean" ||
      !fields || typeof fields !== "object" || Array.isArray(fields) ||
      Object.keys(fields).some(key => key !== "bookType" && !editable.includes(key)) || typeof fields.title !== "string" || !fields.title.trim() ||
      typeof fields.category !== "string" || !Object.hasOwn(intakeOptions.categories,fields.category) ||
      !intakeOptions.categories[fields.category].includes(fields.subcategory) ||
      !intakeOptions.sections[fields.category + "/" + fields.subcategory]?.includes(placement) ||
      (placement === "films" && upload.format !== "mp4")) throw badRequest("invalid_intake");
  if (publish && role !== "owner") throw new HttpError(403,"publisher_denied");
  if (sourceFor(body.id)) throw new HttpError(409,"id_exists");
  const prior = await store.getAdminDraft(body.id);
  const date = prior?.patch.create?.added || new Date(now).toISOString().slice(0,10);
  const status = "draft";
  const record = {...emptyMaterial(body.id,date),access,files:[managedFile(upload,body.id,access)]};
  const patch = patchFor(record,{...fields,status,placements:[{section:placement,order:999999}]});
  const create = {...record,...patch,badge:upload.format.toUpperCase()};
  if (prior && JSON.stringify(prior.patch.create) !== JSON.stringify(create)) throw new HttpError(409,"draft_changed");
  if (prior?.base === catalogVersion && Boolean(prior.patch.ready) === publish) return {id:body.id,revision:prior.revision};
  await store.saveAdminDraft(body.id,actor,catalogVersion,prior?.revision || 0,{create,ready:publish},prior?.base || catalogVersion,drafts => {
    if (duplicateOf(upload,drafts)) throw new HttpError(409,"duplicate_material");
  });
  return {id:body.id,revision:(prior?.revision || 0)+1};
}

module.exports = {cleanEvidence,options,analyze,saveIntake};
