"use strict";
const crypto = require("node:crypto");
const { HttpError, badRequest } = require("./errors");
const { catalogVersion, sourceFor, intakeOptions } = require("./admin-library");
const { createJwksCache } = require("./google");
const uploadPolicy = require("./upload-policy");
const repository = "overh3avennn-design/chinese-learning-platform";
const workflow = "admin-release.yml";
const audience = "chineasy-release-v1";
const json64 = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const jwk = createJwksCache(() => fetch("https://token.actions.githubusercontent.com/.well-known/jwks", { signal: AbortSignal.timeout(4000) }));

async function verifyJob(token, getKey = jwk, now = Date.now()) {
  if (typeof token !== "string" || token.length > 20000) throw new HttpError(403, "job_denied");
  try {
    const [head, body, signature, extra] = token.split(".");
    const header = JSON.parse(Buffer.from(head,"base64url"));
    const p = JSON.parse(Buffer.from(body,"base64url"));
    const ref = "refs/heads/main";
    if (extra || header.alg !== "RS256" || p.iss !== "https://token.actions.githubusercontent.com" || p.aud !== audience ||
        p.repository !== repository || p.ref !== ref || p.workflow_ref !== repository + "/.github/workflows/" + workflow + "@" + ref ||
        p.event_name !== "workflow_dispatch" || !/^\d+$/.test(p.run_id) || !Number.isFinite(p.exp) || p.exp <= now/1000 ||
        !Number.isFinite(p.nbf) || p.nbf > now/1000 + 30) throw Error();
    const key = await getKey(header.kid);
    if (!key || !crypto.verify("RSA-SHA256", Buffer.from(head + "." + body),
      crypto.createPublicKey({ key, format:"jwk" }), Buffer.from(signature,"base64url"))) throw Error();
    return String(p.run_id);
  } catch { throw new HttpError(403, "job_denied"); }
}

async function github(config, permissions = {actions:"write",contents:"read"}) {
  const app = config.releaseApp;
  if (!app?.key || !/^\d+$/.test(app.installation) || !/^\d+$/.test(app.id)) throw new HttpError(503, "release_not_configured");
  const seconds = Math.floor(Date.now()/1000);
  const claims = json64({alg:"RS256",typ:"JWT"}) + "." + json64({iat:seconds-30,exp:seconds+300,iss:app.id});
  const signature = crypto.sign("RSA-SHA256",Buffer.from(claims),app.key).toString("base64url");
  async function send(path, token, method = "GET", data) {
    const r = await fetch("https://api.github.com" + path, { method, redirect:"error", signal:AbortSignal.timeout(6000),
      headers:{ Authorization:"Bearer " + token, "User-Agent":"Chineasy-admin", Accept:"application/vnd.github+json" },
      body:data ? JSON.stringify(data) : undefined }).catch(() => { throw new HttpError(502,"github_unavailable"); });
    if (!r.ok) throw new HttpError(502, ({
      401:"github_auth_failed",403:"github_permission_denied",404:"github_resource_missing",
      409:"github_conflict",422:"github_request_invalid",429:"github_rate_limit"
    })[r.status] || "github_request_failed");
    return r.status === 204 ? {} : r.json();
  }
  const install = await send("/app/installations/" + app.installation + "/access_tokens",claims + "." + signature,"POST",
    { repositories:["chinese-learning-platform"],permissions });
  return (path, method, data) => send("/repos/" + repository + path,install.token,method,data);
}

function selection(value) {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.length || value.length > uploadPolicy.maximum.files ||
      value.some(id => typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) ||
      new Set(value).size !== value.length) throw badRequest("invalid_selection");
  return new Set(value);
}

async function proposal(store, selected = null, ownerSelection = false) {
  const drafts = await store.releaseDrafts();

  const changes = drafts.filter(d => (!selected || selected.has(d.id)) && d.base === catalogVersion && Object.keys(d.patch).length).map(d => {
    const record = sourceFor(d.id);
    if (!record && d.patch.create) {
      const row = d.patch.create;
      if (selected) {
        if (row.status === "draft" && !d.patch.ready && !ownerSelection) throw new HttpError(409,"release_selection_changed");
        if (row.id !== d.id || !["draft","published"].includes(row.status) ||
            !row.files?.length || row.files.some(f => !f.managed) || !row.placements?.length ||
            row.placements.some(p => !intakeOptions.sections[row.category + "/" + row.subcategory]?.includes(p.section)
              || p.section === "films" && row.files.some(f => f.format !== "mp4")))
          throw new HttpError(409,"invalid_intake");
      } else if (row.files && row.status !== "published") return null;
      return {id:d.id,revision:d.revision,before:{},after:selected ? {...row,status:"published"} : row,create:true};
    }
    if (!record) throw new HttpError(409,"catalog_changed");
    return { id:d.id, revision:d.revision, before:Object.fromEntries(Object.keys(d.patch).map(k => [k,record[k] ?? null])), after:d.patch };
  }).filter(Boolean);
  if (selected && (changes.length !== selected.size || changes.some(change => !change.create || change.after.status !== "published")))
    throw new HttpError(409,"release_selection_changed");
  const spec = { catalogVersion, changes };
  return { ...spec, digest:digest(spec) };
}

async function promote(id,actor,store,config) {
  if (!config.enablePromotion) throw new HttpError(503,"production_approval_required");
  const release = await store.getRelease(id);
  const marker = await store.getConfig("release_candidate:" + id,null);
  if (!release || !["review","published"].includes(release.state) || !marker.value) throw new HttpError(409,"release_not_ready");
  const backup = await store.getConfig("release_backup:" + id,null);
  if (!backup.value?.ready) throw new HttpError(409,"backup_required");
  const client = await github(config,{ contents:"write",pages:"read",actions:"read" });
  const sha = marker.value;
  const [head,pages,commit,run] = await Promise.all([client("/git/ref/heads/main"),client("/pages"),
    client("/git/commits/" + sha),client("/actions/runs/" + release.run)]);
  if (run.head_sha !== release.base || run.event !== "workflow_dispatch" || run.path !== ".github/workflows/" + workflow)
    throw new HttpError(409,"release_changed");
  if (pages.build_type !== "workflow" || run.conclusion !== "success") throw new HttpError(409,"release_checks_pending");
  if (commit.parents.length !== 1 || commit.parents[0].sha !== release.base) throw new HttpError(409,"release_changed");
  if (head.object.sha !== sha) {
    if (release.state !== "review" || release.manifest.catalogVersion !== catalogVersion) throw new HttpError(409,"catalog_changed");
    if (!release.manifest.restores) {
      const drafts = await store.releaseDrafts();
      if (release.manifest.changes.some(c => !drafts.some(d => d.id === c.id && d.base === catalogVersion && d.revision === c.revision)))
        throw new HttpError(409,"release_selection_changed");
    }
    if (head.object.sha !== release.base) throw new HttpError(409,"release_changed");
    await uploadPolicy.checkRelease(store,release.manifest);
    const live = await fetch("https://overh3avennn-design.github.io/chinese-learning-platform/release.json", {
      cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4000) });
    if (!live.ok || (await live.json()).sha !== release.base) throw new HttpError(409,"live_base_unverified");
    // Record intent first. Git rejects non-fast-forward changes and protected branch rules remain effective.
    await store.saveConfig("release_promotion:" + id,{ sha,base:release.base },0,actor);
    await require("./publish-files").publishFiles(release.manifest,config.publisherCredentials);
    await client("/git/refs/heads/main","PATCH",{ sha,force:false });
  }
  await store.saveConfig("release_delivery:" + id,{sha},0,actor);
  return { state:"deploying",sha };
}

async function rollbackPreview(id,store) {
  const prior = await store.getRelease(id);
  if (!prior || !["review","published"].includes(prior.state)) throw new HttpError(409,"release_not_ready");
  const changes = prior.manifest.changes.map(c => {
    if (Object.hasOwn(c.after,"audience") || (!c.create && Object.hasOwn(c.after,"access")))
      throw new HttpError(409,"rollback_requires_editor");
    const current = sourceFor(c.id);
    if (!current || Object.keys(c.after).some(k => JSON.stringify(current[k] ?? null) !== JSON.stringify(c.after[k])))
      throw new HttpError(409,"rollback_conflict");
    if (c.create) {
      if (c.id.startsWith("deck:")) throw new HttpError(409,"rollback_requires_editor");
      return {id:c.id,before:{status:current.status},after:{status:"archived"},revision:c.revision};
    }
    const before = {...c.after};
    const after = {...c.before};
    if (Array.isArray(after.files) && after.files.some(f => !before.files.some(now => now.id === f.id)))
      throw new HttpError(409,"rollback_requires_object_restore");
    return { id:c.id,before,after,revision:c.revision };
  });
  const spec = { catalogVersion,changes,restores:id };
  return {...spec,digest:digest(spec)};
}

async function verifyLive(id,store,config) {
  const marker = await store.getConfig("release_candidate:" + id,null);
  if (!marker.value) throw new HttpError(409,"release_not_ready");
  const response = await fetch("https://overh3avennn-design.github.io/chinese-learning-platform/release.json?verify=" + marker.value,
    { cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4500) });
  const sha = response.ok ? (await response.json()).sha : null;
  if (sha !== marker.value || sha !== config.deployedSha) throw new HttpError(409,"live_base_unverified");
  await store.finishRelease(id,"review","published");
  return { state:"published",sha };
}

async function releases(req, actor, store, config, readJson) {
  if (req.method === "GET") {
    if (req.query?.verify && /^[a-f0-9-]{36}$/.test(req.query.verify)) return verifyLive(req.query.verify,store,config);
    if (req.query?.release) {
      const id = req.query.release;
      if (!/^[a-f0-9-]{36}$/.test(id)) throw badRequest("invalid_release");
      const release = await store.getRelease(id);
      if (!release) throw new HttpError(404,"not_found");
      const [backup,promotion] = await Promise.all([
        store.getConfig("release_backup:" + id,null),store.getConfig("release_delivery:" + id,null)
      ]);
      const changes = release.manifest.changes;
      const materials = changes.filter(c => c.create && c.after.files?.[0]?.managed && c.after.placements?.length)
        .map(c => ({id:c.id,title:c.after.title,section:c.after.placements[0].section}));
      const summary = changes.map(c => (c.after.title || c.id) + (c.after.access === "public" ? " · открытый доступ" : ""));
      return {id,state:release.state,run:release.run,materials,summary,backup:backup.value && {
        ready:backup.value.ready,index:backup.value.index,total:backup.value.total
      },promotion:Boolean(promotion.value),promotionEnabled:config.enablePromotion === true};
    }
    const rollback = req.query?.rollback;
    if (rollback && !/^[a-f0-9-]{36}$/.test(rollback)) throw badRequest("invalid_release");
    const selected = selection(req.query?.materials?.split(","));
    if (rollback && selected) throw badRequest("invalid_selection");
    if (selected) return {preview:await proposal(store,selected,actor === config.adminOwnerId)};
    return { preview:rollback ? await rollbackPreview(rollback,store) : await proposal(store), history:await store.releaseHistory() };
  }
  if (req.method !== "POST") throw new HttpError(405,"method_not_allowed");
  if (config.loadReleaseConfig) config = {...config,...await config.loadReleaseConfig()};
  const input = readJson(req);
  if (input.backup === true) return require("./admin-backups").backupStep(input.id,actor,store,config);
  if (input.promote === true) {
    if (!/^[a-f0-9-]{36}$/.test(input.id || "")) throw badRequest("invalid_release");
    return promote(input.id,actor,store,config);
  }
  if (!/^[a-f0-9-]{36}$/.test(input.id || "") || !/^[a-f0-9]{64}$/.test(input.digest || "")) throw badRequest("invalid_release");
  const existing = await store.getRelease(input.id);
  if (existing && (existing.actor !== actor || existing.digest !== input.digest)) throw new HttpError(409,"release_changed");
  if (existing?.state === "failed") throw new HttpError(409,"release_failed");
  if (existing) return { state:existing.state, run:existing.run };
  const selected = selection(input.materials);
  if (selected && input.rollback) throw badRequest("invalid_selection");
  const manifest = input.rollback ? await rollbackPreview(input.rollback,store) : await proposal(store,selected,actor === config.adminOwnerId);
  if (input.digest !== manifest.digest || !manifest.changes.length) throw new HttpError(409,"release_changed");
  await uploadPolicy.checkRelease(store,manifest);
  const client = await github(config);
  const head = await client("/git/ref/heads/main");
  const base = head.object.sha;
  if (base !== config.deployedSha) throw new HttpError(409,"live_base_unverified");
  await store.createRelease(input.id, actor, base, manifest);
  try {
    await client("/actions/workflows/" + workflow + "/dispatches","POST",{ref:"main",inputs:{release_id:input.id}});
  } catch (error) {
    await store.finishRelease(input.id,"queued","failed");
    throw error;
  }
  return { state:"queued" };
}

async function releaseJob(body,store,config) {
  const run = await verifyJob(body.oidc);
  if (config.loadReleaseConfig) await config.loadReleaseConfig();
  if (!/^[a-f0-9-]{36}$/.test(body.id || "")) throw badRequest("invalid_release");
  const r = await store.getRelease(body.id);
  if (!r) throw new HttpError(404,"not_found");
  if (!await store.getUser(r.actor)) throw new HttpError(403,"publisher_denied");
  const state = await store.getAccountState(r.actor);
  if (state.status !== "active" || (r.actor !== config.adminOwnerId && state.role !== "publisher")) throw new HttpError(403,"publisher_denied");
  if (!["build","review","failed"].includes(body.step)) throw badRequest("invalid_step");
  if (body.step === "review") {
    if (!/^[a-f0-9]{40}$/.test(body.candidate || "") || r.run !== run) throw badRequest("invalid_candidate");
    await store.saveConfig("release_candidate:" + body.id,body.candidate,0,r.actor);
  }
  await store.advanceRelease(body.id,run,body.step);
  return body.step === "build" ? { base:r.base,manifest:r.manifest } : { recorded:true };
}
module.exports = { releases, releaseJob, verifyJob, proposal };
