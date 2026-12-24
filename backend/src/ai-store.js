"use strict";
const { TypedValues: V } = require("ydb-sdk");
const { HttpError } = require("./errors");
const { defaults, checkBalance, trialModels, trialLedger } = require("./admin-ai");
function createAIStore({ tx, run, RW, RO }) {
  async function balances(s, month, user) {
    const [rows] = await run(s, `DECLARE $m AS Utf8; DECLARE $u AS Utf8;
      SELECT subject,CAST(charged AS Utf8) AS charged FROM ai_usage WHERE month=$m AND subject IN ("total",$u);`,
      { $m: V.utf8(month), $u: V.utf8(user) });
    return new Map(rows.map(row => [row.subject, Number(row.charged)]));
  }
  async function change(s, month, user, rows, delta) {
    await run(s, `DECLARE $m AS Utf8; DECLARE $u AS Utf8; DECLARE $total AS Uint64; DECLARE $user AS Uint64;
      UPSERT INTO ai_usage (month,subject,charged) VALUES ($m,"total",$total),($m,$u,$user);`,
      { $m: V.utf8(month), $u: V.utf8(user), $total: V.uint64((rows.get("total") || 0) + delta), $user: V.uint64((rows.get(user) || 0) + delta) });
  }
  return {
    reserveAI(id, subject, task, month, caps, rateKey) {
      return tx("reserveAI", RW, async s => {
        const [seen, configs, usage, rate] = await run(s, `DECLARE $id AS Utf8; DECLARE $limit AS Utf8;
          DECLARE $m AS Utf8; DECLARE $u AS Utf8; DECLARE $bucket AS Utf8;
          SELECT id FROM ai_reservations WHERE id=$id;
          SELECT name,revision,value FROM platform_settings WHERE name IN ("ai","platform",$limit) ORDER BY name,revision DESC;
          SELECT subject,CAST(charged AS Utf8) AS charged FROM ai_usage WHERE month=$m AND subject IN ("total",$u);
          SELECT hits FROM ai_rate WHERE bucket=$bucket;`, {
          $bucket:V.utf8(rateKey || ""),$m:V.utf8(month),$u:V.utf8(subject), $id: V.utf8(id),$limit:V.utf8("ai_limit:" + subject) });
        if (seen.length) throw new HttpError(409, "already_reserved");
        const config = name => JSON.parse(configs.find(r => r.name === name)?.value || "{}");
        const current = config("platform");
        if (current.ai === false || current.maintenance) throw new HttpError(503, "ai_disabled");
        const value = { ...defaults, ...config("ai") };
        const override = configs.find(r => r.name === "ai_limit:" + subject);
        if (override && JSON.parse(override.value) !== null) value.perUser = JSON.parse(override.value);
        // One non-renewing ledger across months, instances and revisions in the isolated test DB.
        if (month === trialLedger) {
          if (value.model !== trialModels.model || value.visionModel !== trialModels.visionModel ||
              task !== "chat" || subject !== "guests") throw new HttpError(403,"trial_policy");
          value.monthly = Math.min(500,value.monthly);
          value.perUser = Math.min(500,value.perUser);
        }
        const model = task === "notebook-cards" ? value.visionModel : value.model;
        const cap = caps[model];
        if (!cap || !Number.isSafeInteger(cap.kopecks) || cap.kopecks < 1 || !(Date.parse(cap.until) > Date.now()) ||
          value.maxCharge < cap.kopecks) throw new HttpError(503, "ai_price_unverified");
        const rows = new Map(usage.map(row => [row.subject, Number(row.charged)]));
        checkBalance(value, rows.get("total") || 0, rows.get(subject) || 0);
        if (rateKey) {
          const now = Date.now();
          const hits = JSON.parse(rate[0]?.hits || "[]").filter(t => t > now - 60000);
          if (hits.length >= 20) throw new HttpError(429,"rate_limited");
          hits.push(now);
          await run(s, `DECLARE $bucket AS Utf8; DECLARE $hits AS Utf8;
            UPSERT INTO ai_rate (bucket,hits,recorded) VALUES ($bucket,$hits,CurrentUtcTimestamp());`,
            {$bucket:V.utf8(rateKey),$hits:V.utf8(JSON.stringify(hits))});
        }
        await change(s, month, subject, rows, value.maxCharge);
        await run(s, `DECLARE $id AS Utf8; DECLARE $u AS Utf8; DECLARE $m AS Utf8; DECLARE $n AS Uint64;
          INSERT INTO ai_reservations (id,month,subject,reserved,settled,recorded)
          VALUES ($id,$m,$u,$n,false,CurrentUtcTimestamp());`, { $id: V.utf8(id), $m: V.utf8(month), $u: V.utf8(subject), $n: V.uint64(value.maxCharge) });
        return { model, prompt: value.prompt };
      });
    },
    checkAIRate() {
      return tx("checkAIRate",RO,s=>run(s,'SELECT hits FROM ai_rate WHERE bucket="readiness";'));
    },
    // A serverless runtime can suspend as soon as the browser disconnects.
    // Save the provider reference while the stream is still open.
    trackAI(id,generation) {
      return tx("trackAI",RW,async s=>{
        const key={$id:V.utf8(id)};
        const [rows] = await run(s,`DECLARE $id AS Utf8;
          SELECT settled FROM ai_reservations WHERE id=$id;`,key);
        if (!rows.length) throw new HttpError(404,"not_found");
        if (!rows[0].settled) await run(s,`DECLARE $id AS Utf8; DECLARE $g AS Utf8;
          UPSERT INTO ai_receipts (id,generation,recorded) VALUES ($id,$g,CurrentUtcTimestamp());`,
          {...key,$g:V.utf8(generation)});
        return {tracked:!rows[0].settled};
      });
    },
    pendingAI() {
      return tx("pendingAI",RO,async s => {
        const [rows] = await run(s,`SELECT q.id AS id,q.generation AS generation FROM ai_receipts AS q
          INNER JOIN ai_reservations AS r ON q.id=r.id
          WHERE r.settled=true OR q.recorded < CurrentUtcTimestamp()-Interval("PT3M")
          ORDER BY id LIMIT 50;`);
        return rows;
      });
    },
    settleAI(id, actual, error, generation) {
      return tx("settleAI", RW, async s => {
        const [rows] = await run(s, "DECLARE $id AS Utf8; SELECT month,subject,CAST(reserved AS Utf8) AS amount,CAST(actual AS Utf8) AS actual,settled FROM ai_reservations WHERE id=$id;", { $id: V.utf8(id) });
        const r = rows[0];
        if (!r) throw new HttpError(404, "not_found");
        // Неизвестную цену можно уточнить один раз подтверждённой суммой.
        if (r.settled && (actual === null || r.actual != null)) return { settled: true };
        if (actual !== null) {
          const used = await balances(s, r.month, r.subject);
          await change(s, r.month, r.subject, used, actual - Number(r.amount));
        }
        if (actual === null && generation) {
          await run(s,`DECLARE $id AS Utf8; DECLARE $g AS Utf8;
            UPSERT INTO ai_receipts (id,generation,recorded) VALUES ($id,$g,CurrentUtcTimestamp());`,
            {$id:V.utf8(id),$g:V.utf8(generation)});
        } else if ((r.settled || generation) && actual !== null) {
          await run(s,"DECLARE $id AS Utf8; DELETE FROM ai_receipts WHERE id=$id;",{$id:V.utf8(id)});
        }
        const params = { $id: V.utf8(id), $error: V.utf8(error) };
        if (actual !== null) params.$n = V.uint64(actual);
        await run(s, "DECLARE $id AS Utf8; DECLARE $error AS Utf8;" + (actual === null ? "" : "DECLARE $n AS Uint64;") +
          " UPDATE ai_reservations SET settled=true,error=$error" + (actual === null ? "" : ",actual=$n") + " WHERE id=$id;", params);
        return { settled: true };
      });
    },
    latestAIHealth() {
      return tx("latestAIHealth",RO,async s => {
        const [rows] = await run(s,`SELECT CAST(recorded AS Utf8) AS observed,error
          FROM ai_reservations WHERE settled=true ORDER BY recorded DESC LIMIT 1;`);
        return rows[0] ? {observed:rows[0].observed,ok:!rows[0].error} : null;
      });
    },
    aiSummary(month) {
      return tx("aiSummary", RO, async s => {
        const [used, errors, sums] = await run(s, `DECLARE $m AS Utf8;
          SELECT CAST(charged AS Utf8) AS used FROM ai_usage WHERE month=$m AND subject="total";
          SELECT error,CAST(COUNT(*) AS Utf8) AS total FROM ai_reservations WHERE month=$m AND error!="" GROUP BY error;
          SELECT CAST(SUM(actual) AS Utf8) AS cost FROM ai_reservations WHERE month=$m;`, { $m: V.utf8(month) });
        return { used: Number(used[0]?.used || 0), cost: Number(sums[0]?.cost || 0), errors };
      });
    }
  };
}
module.exports = { createAIStore };
