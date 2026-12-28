"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { analyze, saveIntake } = require("../src/admin-intake");
const { proposal } = require("../src/admin-releases");
const { catalogVersion,inventory } = require("../src/admin-library");
const { internalAI,identityTicket } = require("../src/admin-ai");

function fixture(overrides = {}) {
  const upload = {id:randomUUID(),actor:"owner",state:"verified",format:"pdf",sha256:"f".repeat(64),size:30,
    evidence:{title:"Словарь HSK 3.0",author:"Имя автора",text:"Словарь HSK 3.0. Слова по теме семья. HSK 5."},...overrides};
  const drafts = new Map();
  const store = {
    getUpload: async id => id === upload.id ? upload : null,
    getAdminDraft: async id => drafts.get(id),
    releaseDrafts: async () => [...drafts.values()],
    saveAdminDraft: async (id,actor,base,revision,patch,previous,guard) => {
      guard([...drafts.values()]);
      drafts.set(id,{id,base,patch,revision:revision+1});
    },
    getConfig: async (name,value) => ({value})
  };
  return {upload,store,drafts};
}

const fields = {title:"Материал для проверки",category:"additional",subcategory:"books",language:"русский",
  cover:"images/icons/bamboo.svg"};

test("intake attaches only a verified own file and saves private drafts by default", async () => {
  const {upload,store,drafts} = fixture();
  const body = {id:upload.id,fields,placement:"additional/books"};
  await assert.rejects(saveIntake(body,"other","editor",store,Date.now()),{status:404});
  await assert.rejects(saveIntake({...body,publish:true},"owner","editor",store,Date.now()),{status:403});
  upload.state = "scanning";
  await assert.rejects(saveIntake(body,"owner","editor",store,Date.now()),{code:"verification_required"});
  upload.state = "verified";
  await saveIntake(body,"owner","editor",store,Date.now());
  const material = drafts.get(upload.id).patch.create;
  assert.equal(material.status,"draft");
  assert.equal(material.access,"private");
  assert.equal(material.files[0].storage,undefined);
  assert.equal(material.language,"русский");
  assert.equal(material.placements[0].section,"additional/books");
  await assert.rejects(proposal(store,new Set([upload.id])),{code:"release_selection_changed"});
});

test("selected release uses only included publication drafts and checks the catalog base", async () => {
  const {upload,store,drafts} = fixture();
  const other = inventory().find(row => row.status === "published");
  drafts.set(other.id,{id:other.id,base:catalogVersion,patch:{title:"Другая правка"},revision:1});
  await saveIntake({id:upload.id,fields,placement:"additional/books",publish:true},"owner","owner",store,Date.now());
  const preview = await proposal(store,new Set([upload.id]));
  assert.deepEqual(preview.changes.map(row => row.id),[upload.id]);
  assert.equal(preview.changes[0].after.status,"published");
  assert.notEqual(preview.digest,(await proposal(store)).digest);
  drafts.get(upload.id).base = "old";
  await assert.rejects(proposal(store,new Set([upload.id])),{code:"release_selection_changed"});
});

test("intake detects legacy catalog duplicates and duplicates in saved drafts", async () => {
  const row = inventory().find(row => row.status === "published" && row.files.some(f => f.checksum.algorithm === "md5"));
  const file = row.files.find(f => f.checksum.algorithm === "md5");
  const legacy = fixture({size:file.size,evidence:{md5:file.checksum.value}});
  const body = {id:legacy.upload.id,fields,placement:"additional/books"};
  assert.equal((await analyze(body,"owner",legacy.store,{},Date.now())).duplicate,row.title);
  await assert.rejects(saveIntake(body,"owner","editor",legacy.store,Date.now()),{code:"duplicate_material"});
  const queued = fixture();
  const other = randomUUID();
  queued.drafts.set(other,{id:other,base:catalogVersion,patch:{create:{id:other,title:"Ранее загружен",
    files:[{size:queued.upload.size,checksum:{algorithm:"sha256",value:queued.upload.sha256}}]}}});
  await assert.rejects(saveIntake({...body,id:queued.upload.id},"owner","owner",queued.store,Date.now()),{code:"duplicate_material"});
});

test("AI intake is opt-in and accepts only supported suggestions grounded in the file", async () => {
  const {upload,store} = fixture();
  let requests = 0;
  const config = {jwtSecret:"x".repeat(40),aiServiceKey:"y".repeat(40),materialAI:false,materialFetch:async (_url,request) => {
    requests++;
    const input = JSON.parse(request.body);
    assert.equal(input.data.document.text,upload.evidence.text);
    assert.equal(Object.hasOwn(input.data.document,"md5"),false);
    return Response.json({result:{
      description:{value:"Слова по теме семья.",evidence:"Слова по теме семья."},
      source:{value:"Неизвестный источник",evidence:"Слова по теме семья."},
      author:{value:"Чужой автор",evidence:"Имя автора"},
      levels:{value:["hsk-6"],evidence:"HSK 5"}
    }});
  }};
  const body = {id:upload.id,requestId:randomUUID()};
  const local = await analyze(body,"owner",store,config,Date.now());
  assert.deepEqual(local.fields.levels,["hsk-5"]);
  assert.deepEqual(local.fields.standards,["3.0"]);
  await assert.rejects(analyze({...body,external:true},"owner",store,config,Date.now()),{status:403});
  assert.equal(requests,0);
  config.materialAI = true;
  const result = await analyze({...body,external:true},"owner",store,config,Date.now());
  assert.equal(requests,1);
  assert.equal(result.fields.author,"Имя автора");
  assert.equal(result.fields.source,undefined);
  assert.equal(result.fields.description,"Слова по теме семья.");
  assert.deepEqual(result.fields.levels,["hsk-5"]);
  config.materialFetch = async () => Response.json({result:{admin:true}});
  await assert.rejects(analyze({...body,external:true},"owner",store,config,Date.now()),{code:"invalid_ai_metadata"});
});

test("AI budget only reserves this task for an authorized administration account", async () => {
  const now = Date.now();
  const config = {materialAI:true,adminOwnerId:"owner",jwtSecret:"x".repeat(40),aiServiceKey:"y".repeat(40)};
  let reserved = 0;
  const store = {
    getUser: async id => ({id}),
    getAccountState: async id => ({status:"active",role:id === "editor" ? "editor" : "member"}),
    reserveAI: async () => ++reserved
  };
  const input = {requestId:randomUUID(),task:"material-metadata",serviceKey:config.aiServiceKey};
  await assert.rejects(internalAI("/internal/ai/reserve",input,store,config,now),{status:403});
  const ticket = id => identityTicket(id,config,now).token;
  await assert.rejects(internalAI("/internal/ai/reserve",{...input,ticket:ticket("member")},store,config,now),{status:403});
  assert.equal(await internalAI("/internal/ai/reserve",{...input,ticket:ticket("editor")},store,config,now),1);
});

test("publishing keeps a recoverable draft, excludes empty cards and retries without a second revision", async () => {
  const {upload,store,drafts} = fixture();
  const id = randomUUID();
  drafts.set(id,{id,base:catalogVersion,patch:{create:{id,files:[],status:"draft"}},revision:1});
  const body = {id:upload.id,fields,placement:"additional/books",publish:true};
  const first = await saveIntake(body,"owner","owner",store,Date.now());
  assert.deepEqual(await saveIntake(body,"owner","owner",store,Date.now()),first);
  assert.equal(drafts.get(upload.id).patch.create.status,"draft");
  assert.deepEqual((await proposal(store)).changes,[]);
  assert.equal((await proposal(store,new Set([upload.id]))).changes[0].after.status,"published");
  await assert.rejects(proposal(store,new Set([id]),true),{code:"invalid_intake"});
  await assert.rejects(saveIntake({...body,access:"public"},"owner","owner",store,Date.now()),{code:"draft_changed"});
});

test("CSCA intake covers all subjects before the first release", async () => {
  const options = require("../src/admin-intake").options({});
  assert.equal(options.categories.csca.length,5);
  for (const subject of options.categories.csca) {
    const placements = options.sections["csca/" + subject];
    assert.equal(placements.length,6);
    const {upload,store} = fixture();
    const body = {id:upload.id,fields:{...fields,category:"csca",subcategory:subject},publish:true};
    await assert.rejects(saveIntake({...body,placement:"additional/books"},"owner","owner",store,Date.now()),
      {code:"invalid_intake"});
    await saveIntake({...body,placement:placements[2]},"owner","owner",store,Date.now());
    const {changes} = await proposal(store,new Set([upload.id]));
    assert.equal(changes[0].after.placements[0].section,"csca/" + subject + "#practice");
    assert.equal(changes[0].after.access,"private");
  }
});

test("PDF intake preserves the book layout choice and rejects unsupported types", async () => {
  const {upload,store,drafts} = fixture();
  const body = {id:upload.id,placement:"additional/business-chinese",
    fields:{...fields,subcategory:"business-chinese",bookType:"textbook",cover:""}};
  await assert.rejects(saveIntake({...body,fields:{...body.fields,bookType:"pdf"}},"owner","editor",store,Date.now()),
    {code:"invalid_fields"});
  await saveIntake(body,"owner","editor",store,Date.now());
  assert.equal(drafts.get(upload.id).patch.create.bookType,"textbook");
});

test("journal intake keeps all six levels and the business shelf remains available", async () => {
  const {intakeOptions} = require("../src/admin-library");
  assert.deepEqual(intakeOptions.sections["journals/journals"],
    [1,2,3,4,5,6].map(level => "library/journals/index.html#" + level));
  assert.ok(intakeOptions.sections["additional/business-chinese"].includes("additional/business-chinese"));
  for (const placement of intakeOptions.sections["journals/journals"]) {
    const {upload,store,drafts} = fixture();
    await saveIntake({id:upload.id,fields:{...fields,category:"journals",subcategory:"journals",cover:""},placement},
      "owner","editor",store,Date.now());
    assert.equal(drafts.get(upload.id).patch.create.placements[0].section,placement);
  }
});

test("every configured library destination accepts its first upload", async () => {
  for (const [key, placements] of Object.entries(require("../src/library-sections.json"))) {
    const [category, subcategory] = key.split("/");
    for (const placement of placements) {
      const {upload,store} = fixture();
      await saveIntake({id:upload.id,fields:{...fields,category,subcategory},publish:true,placement},
        "owner","owner",store,Date.now());
      const {changes} = await proposal(store,new Set([upload.id]));
      assert.equal(changes[0].after.placements[0].section,placement);
    }
  }
});
