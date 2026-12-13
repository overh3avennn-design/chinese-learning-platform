"use strict";
const {Driver,getCredentialsFromEnv,StatusCode,TypedValues:V} = require("ydb-sdk");
const {parseYdbEndpoint} = require("../src/ydb-endpoint");
const {deploymentValues,prepareSnapshot} = require("../src/runtime-config");
const {execFileSync} = require("node:child_process");
const {writeFileSync} = require("node:fs");
let stage = "snapshot_writer";
let storageStatus;
async function main() {
  const writer = process.env.CONFIG_WRITER_SA_ID;
  if (!/^[a-z0-9]{12,32}$/.test(writer || "")) throw Error("snapshot_writer_missing");
  stage = "deployment_json";
  const values = deploymentValues(process.env);
  const grants = JSON.parse(process.env.LIBRARY_GRANTS || "{}");
  stage = "snapshot_encrypt";
  const sections = ["service","release"];
  const snapshots = sections.map(section=>prepareSnapshot(values,section,"chineasy-private"));
  stage = "snapshot_writer_token";
  const token = execFileSync("yc",["iam","create-token","--impersonate-service-account-id",writer],
    {encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:20000}).trim();
  for (const [index,snapshot] of snapshots.entries()) {
    stage = `snapshot_upload_${sections[index]}`;
    const result = await fetch(snapshot.url,{method:"PUT",body:snapshot.body,redirect:"error",signal:AbortSignal.timeout(6000),
      headers:{ Authorization:"Bearer " + token,"If-None-Match":"*","Content-Type":"application/octet-stream" }});
    if (!result.ok) {
      storageStatus = result.status;
      throw Error("snapshot_upload_failed");
    }
  }
  stage = "ydb_connect";
  const driver = new Driver({...parseYdbEndpoint(process.env.YDB_CONNECTION),authService:getCredentialsFromEnv()});
  try {
    if (!await driver.ready(20000)) throw Error("database_not_ready");
    stage = "library_grants";
    await driver.queryClient.do({txSettings:{serializableReadWrite:{}},fn:async s => {
      async function execute(text, parameters) {
        const res = await s.execute({text,parameters});
        for await (const rs of res.resultSets) for await (const _ of rs.rows) {}
        await res.opFinished;
      }
      for (const [ref,users] of Object.entries(grants)) {
        if (!Object.hasOwn(require("../src/library-files.json"),ref)) continue;
        for (const user of users) {
          // A persisted revoke is an existing row and must survive repeated deployments.
          await execute(`DECLARE $ref AS Utf8; DECLARE $user AS Utf8;
            $existing = SELECT user_id FROM file_grants WHERE ref=$ref AND user_id=$user;
            INSERT INTO file_grants (ref,user_id,allowed,revision)
            SELECT ref,user_id,allowed,revision
            FROM AS_TABLE([AsStruct($ref AS ref,$user AS user_id,true AS allowed,1u AS revision)])
            WHERE NOT EXISTS (SELECT * FROM $existing);`,
            {$ref:V.utf8(ref),$user:V.utf8(user)});
        }
      }
    }});
    stage = "snapshot_pointer_file";
    writeFileSync(process.argv[2],snapshots.map(snapshot=>snapshot.pointer).join("\n")+"\n",{mode:0o600,flag:"wx"});
  } finally { await driver.destroy().catch(()=>{}); }
}
main().catch(error=>{
  const ydbStatus = StatusCode[error?.constructor?.status];
  const status = storageStatus !== undefined ? `, HTTP ${storageStatus}` : ydbStatus ? `, YDB ${ydbStatus}` : "";
  console.error(`Не удалось подготовить конфигурацию сервера (${stage}${status}). Версия функции не создана.`);
  process.exitCode = 1;
});
