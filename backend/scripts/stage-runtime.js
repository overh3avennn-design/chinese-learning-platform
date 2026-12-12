"use strict";
const {Driver,getCredentialsFromEnv,TypedValues:V} = require("ydb-sdk");
const {parseYdbEndpoint} = require("../src/ydb-endpoint");
const {deploymentValues,seal} = require("../src/runtime-config");
const {writeFileSync} = require("node:fs");
async function main() {
  const data = seal(deploymentValues(process.env));
  const grants = JSON.parse(process.env.LIBRARY_GRANTS || "{}");
  const driver = new Driver({...parseYdbEndpoint(process.env.YDB_CONNECTION),authService:getCredentialsFromEnv()});
  try {
    if (!await driver.ready(20000)) throw Error("database_not_ready");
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
            SELECT $ref AS ref,$user AS user_id,true AS allowed,1u AS revision WHERE NOT EXISTS (SELECT * FROM $existing);`,
            {$ref:V.utf8(ref),$user:V.utf8(user)});
        }
      }
      await execute("DECLARE $id AS Utf8; DECLARE $cipher AS Utf8; INSERT INTO deployment_config (id,ciphertext) VALUES ($id,$cipher);",
        {$id:V.utf8(data.id),$cipher:V.utf8(data.ciphertext)});
    }});
    writeFileSync(process.argv[2],data.id + "." + data.key,{mode:0o600,flag:"wx"});
  } finally { await driver.destroy().catch(()=>{}); }
}
main().catch(()=>{console.error("Не удалось подготовить конфигурацию сервера. Версия функции не создана.");process.exitCode=1;});
