"use strict";
const { TypedValues: V } = require("ydb-sdk");
const { randomUUID } = require("node:crypto");
const { HttpError } = require("./errors");

function createAdminStore({ tx, run, RW, RO, readUser }) {
  async function state(session, id) {
    const [rows] = await run(session, "DECLARE $id AS Utf8; SELECT role,status,revision FROM account_admin_state WHERE user_id=$id;",
      { $id: V.utf8(id) });
    return rows[0] || { role: "member", status: "active", revision: 0 };
  }
  async function audit(session, actor, action, target) {
    await run(session, `DECLARE $event AS Utf8; DECLARE $actor AS Utf8; DECLARE $action AS Utf8; DECLARE $target AS Utf8;
      INSERT INTO admin_audit (event_id,actor,action,target,created_at)
      VALUES ($event,$actor,$action,$target,CurrentUtcTimestamp());`, {
      $event: V.utf8(randomUUID()), $actor: V.utf8(actor), $action: V.utf8(action), $target: V.utf8(target)
    });
  }
  return {
    registrationCount(since) {
      return tx("registrationCount",RO,async s => {
        const [rows] = await run(s,`DECLARE $since AS Timestamp;
          SELECT CAST(COUNT(*) AS Utf8) AS total FROM users WHERE created_at >= $since;`,{$since:V.timestamp(since)});
        return Number(rows[0].total);
      });
    },
    latestRelease() {
      return tx("latestRelease",RO,async s => {
        const [rows] = await run(s,`SELECT state,CAST(created AS Utf8) AS created FROM admin_releases ORDER BY created DESC LIMIT 1;`);
        return rows[0] || null;
      });
    },
    countOpenDrafts() {
      return tx("countOpenDrafts",RO,async s => {
        const base = require("./admin-library").catalogVersion;
        const [rows] = await run(s,`DECLARE $base AS Utf8;
          SELECT CAST(COUNT(*) AS Utf8) AS total FROM admin_drafts WHERE base_sha=$base AND patch!="{}";`,
          {$base:V.utf8(base)});
        return Number(rows[0].total);
      });
    },
    releaseDrafts() {
      return tx("releaseDrafts", RO, async s => {
        const [rows] = await run(s, "SELECT id,revision,base_sha AS base,patch FROM admin_drafts ORDER BY id;");
        return rows.map(r => ({ id:r.id,revision:r.revision,base:r.base,patch:JSON.parse(r.patch) }));
      });
    },
    async releaseHistory() {
      return tx("releaseHistory", RO, async s => {
        const [rows] = await run(s,"SELECT id,state,base,run,CAST(created AS Utf8) AS created FROM admin_releases ORDER BY created DESC LIMIT 50;");
        if (rows.length) {
          const names = rows.map(r => "release_delivery:" + r.id);
          const [promoted] = await run(s,"DECLARE $names AS List<Utf8>; SELECT name FROM platform_settings WHERE name IN $names AND revision=1u;",
            {$names:V.list(require("ydb-sdk").Types.UTF8,names)});
          const ids = new Set(promoted.map(r=>r.name));
          return rows.map(r=>({...r,promotion:ids.has("release_delivery:" + r.id)}));
        }
        return rows;
      });
    },
    getRelease(id) {
      return tx("getRelease",RO,async s => {
        const [rows] = await run(s,"DECLARE $id AS Utf8; SELECT actor,base,digest,manifest,state,run FROM admin_releases WHERE id=$id;", { $id:V.utf8(id) });
        return rows[0] ? { ...rows[0],manifest:JSON.parse(rows[0].manifest) } : null;
      });
    },
    createRelease(id,actor,base,manifest) {
      return tx("createRelease",RW,async s => {
        await run(s,`DECLARE $id AS Utf8; DECLARE $actor AS Utf8; DECLARE $base AS Utf8; DECLARE $digest AS Utf8; DECLARE $manifest AS Utf8;
          INSERT INTO admin_releases (id,actor,base,digest,manifest,state,created)
          VALUES ($id,$actor,$base,$digest,$manifest,"queued",CurrentUtcTimestamp());`, {
          $id:V.utf8(id),$actor:V.utf8(actor),$base:V.utf8(base),$digest:V.utf8(manifest.digest),$manifest:V.utf8(JSON.stringify(manifest))
        });
        await audit(s,actor,"prepare_release",id);
      });
    },
    finishRelease(id,expected,next) {
      return tx("finishRelease",RW,async s => {
        await run(s,`DECLARE $id AS Utf8; DECLARE $expected AS Utf8; DECLARE $next AS Utf8;
          UPDATE admin_releases SET state=$next WHERE id=$id AND state=$expected;`,
          {$id:V.utf8(id),$expected:V.utf8(expected),$next:V.utf8(next)});
      });
    },
    advanceRelease(id,runId,step) {
      return tx("advanceRelease",RW,async s => {
        const key = { $id:V.utf8(id) };
        const [rows] = await run(s,"DECLARE $id AS Utf8; SELECT run,state FROM admin_releases WHERE id=$id;",key);
        const row = rows[0];
        if (!row || (row.run && row.run !== runId) || (row.state === "queued" && !["build","failed"].includes(step)) || row.state === "published" ||
            (["failed","review"].includes(row.state) && row.state !== step)) throw new HttpError(409,"release_changed");
        await run(s,`DECLARE $id AS Utf8; DECLARE $run AS Utf8; DECLARE $step AS Utf8;
          UPDATE admin_releases SET run=$run,state=$step WHERE id=$id;`,{ ...key,$run:V.utf8(runId),$step:V.utf8(step) });
      });
    },
    recentUploads(actor,now) {
      return tx("recentUploads",RO,async s => {
        const [rows] = await run(s,`DECLARE $actor AS Utf8; DECLARE $now AS Utf8;
          SELECT id, JSON_VALUE(CAST(value AS Json),"$.state") AS state,
            JSON_VALUE(CAST(value AS Json),"$.format") AS fmt,
            JSON_VALUE(CAST(value AS Json),"$.size") AS size,
            JSON_VALUE(CAST(value AS Json),"$.expires") AS expires
          FROM admin_uploads WHERE JSON_VALUE(CAST(value AS Json),"$.actor")=$actor
            AND (JSON_VALUE(CAST(value AS Json),"$.expires")>$now OR
                 JSON_VALUE(CAST(value AS Json),"$.state") IN ("rejected","scan_error"))
            AND JSON_VALUE(CAST(value AS Json),"$.state")!="receiving"
            AND id NOT IN (SELECT id FROM admin_drafts)
          ORDER BY expires DESC LIMIT 40;`,{$actor:V.utf8(actor),$now:V.utf8(String(now))});
        return rows.map(({id,state,fmt,size})=>({id,state,format:fmt,size:Number(size)}));
      });
    },
    getUpload(id) {
      return tx("getUpload", RO, async s => {
        const [rows] = await run(s, "DECLARE $id AS Utf8; SELECT value FROM admin_uploads WHERE id=$id;", { $id: V.utf8(id) });
        return rows[0] ? JSON.parse(rows[0].value) : null;
      });
    },
    saveUpload(value, expected) {
      return tx("saveUpload", RW, async s => {
        const key = { $id: V.utf8(value.id) };
        const [rows] = await run(s, "DECLARE $id AS Utf8; SELECT revision FROM admin_uploads WHERE id=$id;", key);
        if ((rows[0]?.revision || 0) !== expected) throw new HttpError(409, "upload_changed");
        await run(s, `DECLARE $id AS Utf8; DECLARE $rev AS Uint32; DECLARE $value AS Utf8;
          UPSERT INTO admin_uploads (id,revision,value) VALUES ($id,$rev,$value);`,
          { ...key, $rev: V.uint32(expected + 1), $value: V.utf8(JSON.stringify({ ...value, revision: expected + 1 })) });
        if (!expected || ["quarantined","scanning","verified","rejected"].includes(value.state)) await audit(s, value.actor, "upload_" + value.state, value.id);
      });
    },
    reportDeck(key, actor, reason) {
      return tx("reportDeck", RW, async session => {
        await run(session, `DECLARE $deck AS Utf8; DECLARE $actor AS Utf8; DECLARE $reason AS Utf8;
          UPSERT INTO deck_reports (deck,actor,reason) VALUES ($deck,$actor,$reason);`,
          { $deck: V.utf8(key), $actor: V.utf8(actor), $reason: V.utf8(reason) });
        return { accepted: true };
      });
    },
    resolveDeckReports(key,actor) {
      return tx("resolveDeckReports",RW,async session => {
        const params = {$deck:V.utf8(key)};
        const [rows] = await run(session,`DECLARE $deck AS Utf8;
          SELECT CAST(COUNT(*) AS Utf8) AS total FROM deck_reports WHERE deck=$deck;`,params);
        const total = Number(rows[0].total);
        if (total) {
          await run(session,"DECLARE $deck AS Utf8; DELETE FROM deck_reports WHERE deck=$deck;",params);
          await audit(session,actor,"resolve_deck_reports_" + total,key);
        }
        return {resolved:total};
      });
    },
    deckReports() {
      return tx("deckReports", RO, async session => {
        const [rows] = await run(session, "SELECT deck,reason,CAST(COUNT(*) AS Utf8) AS total FROM deck_reports GROUP BY deck,reason;");
        return rows;
      });
    },
    getConfig(name, defaults) {
      return tx("getConfig", RO, async session => {
        const [rows] = await run(session, "DECLARE $name AS Utf8; SELECT value, revision FROM platform_settings WHERE name=$name ORDER BY revision DESC LIMIT 10;", { $name: V.utf8(name) });
        const versions = rows.map(r => ({ revision: r.revision, value: JSON.parse(r.value) }));
        return { ...(versions[0] || { revision: 0, value: defaults }), history: versions.slice(1) };
      });
    },
    saveConfig(name, value, revision, actor) {
      return tx("saveConfig", RW, async session => {
        const key = { $name: V.utf8(name) };
        const [rows] = await run(session, "DECLARE $name AS Utf8; SELECT revision,value FROM platform_settings WHERE name=$name ORDER BY revision DESC LIMIT 1;", key);
        const serialized = JSON.stringify(value);
        if (rows[0]?.revision === revision + 1 && rows[0].value === serialized) return { revision: revision + 1 };
        if ((rows[0]?.revision || 0) !== revision) throw new HttpError(409, "settings_changed");
        await run(session, `DECLARE $name AS Utf8; DECLARE $rev AS Uint32; DECLARE $value AS Utf8;
          INSERT INTO platform_settings (name,revision,value) VALUES ($name,$rev,$value);`,
          { ...key, $rev: V.uint32(revision + 1), $value: V.utf8(serialized) });
        await audit(session, actor, "settings_revision_" + (revision + 1), name);
        return { revision: revision + 1 };
      });
    },
    // Одна строка на раздел и московский день. Время отдельного запроса не пишем.
    incrementBasic(section, opening, now, firstToday = null) {
      const day = require("./audience").day(now);
      return tx("basic",RW,async session => {
        const key = {$id:V.utf8("basic:"+day+":"+section)};
        const [rows] = await run(session,"DECLARE $id AS Utf8; SELECT material FROM activity_events WHERE event_id=$id;",key);
        const row = rows.length ? JSON.parse(rows[0].material) : {day,section,openings:0,views:0};
        row.views++;
        if (opening) row.openings++;
        if (firstToday !== null) row.browsers = (row.browsers || 0) + Number(firstToday);
        // UPSERT затрагивает индекс recorded и отклоняется при COMMIT под runtime.
        // В существующей строке меняется только счётчик. Чтение и запись в одной RW-транзакции.
        const params = {...key,$data:V.utf8(JSON.stringify(row))};
        if (rows.length) {
          await run(session,`DECLARE $id AS Utf8; DECLARE $data AS Utf8;
            UPDATE activity_events SET material=$data WHERE event_id=$id;`,params);
        } else {
          await run(session,`DECLARE $id AS Utf8; DECLARE $data AS Utf8; DECLARE $date AS Timestamp;
            INSERT INTO activity_events (event_id,kind,subject,material,recorded) VALUES ($id,"basic","",$data,$date);`,
            {...params,$date:V.timestamp(new Date(day+"T00:00:00+03:00"))});
        }
        return {recorded:true};
      });
    },
    basicReport(range,now) {
      const {DAY,summarizeBasic} = require("./audience");
      return tx("basicReport",RO,async session => {
        const [rows] = await run(session,`DECLARE $start AS Timestamp; DECLARE $end AS Timestamp;
          SELECT material FROM activity_events VIEW idx_recorded WHERE kind="basic" AND recorded >= $start AND recorded < $end;`,
          {$start:V.timestamp(new Date(Math.max(range.start,now-90*DAY))),$end:V.timestamp(new Date(range.end))});
        return summarizeBasic(rows);
      });
    },
    eraseAudience(subject) {
      return tx("eraseAudience",RW,async session => {
        await run(session,`DECLARE $subject AS Utf8;
          DELETE FROM activity_events WHERE subject=$subject AND kind LIKE "aud_%";`,
          {$subject:V.utf8(subject)});
      });
    },
    recordActivity(id, kind, subject, material) {
      return tx("activity", RW, async session => {
        const key = { $id: V.utf8(id) };
        const [seen] = await run(session, "DECLARE $id AS Utf8; SELECT event_id FROM activity_events WHERE event_id=$id;", key);
        if (!seen.length) await run(session, `DECLARE $id AS Utf8; DECLARE $kind AS Utf8; DECLARE $subject AS Utf8; DECLARE $material AS Utf8;
          INSERT INTO activity_events (event_id,kind,subject,material,recorded) VALUES ($id,$kind,$subject,$material,CurrentUtcTimestamp());`,
          { ...key, $kind: V.utf8(kind), $subject: V.utf8(subject || ""), $material: V.utf8(material || "") });
        return { recorded: true };
      });
    },
    audienceNow(since) {
      return tx("audienceNow",RO,async session => {
        const [rows] = await run(session,`DECLARE $since AS Timestamp;
          SELECT CAST(COUNT(DISTINCT subject) AS Utf8) AS total FROM activity_events VIEW idx_recorded
          WHERE recorded >= $since AND subject != "" AND kind LIKE "aud_%";`,{$since:V.timestamp(new Date(since))});
        return Number(rows[0].total);
      });
    },
    audienceReport(range, now) {
      return tx("audienceReport",RO,async session => {
        const {DAY,aggregate} = require("./audience");
        const floor = Math.max(now - 90*DAY, Math.min(range.start,range.previousStart ?? range.start,now-300000)-1800000);
        const params = {$floor:V.timestamp(new Date(floor)), $start:V.timestamp(new Date(range.start)),
          $end:V.timestamp(new Date(range.end)), $pstart:V.timestamp(new Date(range.previousStart ?? 0)),
          $pend:V.timestamp(new Date(range.previousEnd ?? 0)),  $now:V.timestamp(new Date(now)), $live:V.timestamp(new Date(now - 300000))};
        const [rows, first, registrations] = await run(session,`DECLARE $floor AS Timestamp; DECLARE $start AS Timestamp; DECLARE $end AS Timestamp;
          DECLARE $pstart AS Timestamp; DECLARE $pend AS Timestamp; DECLARE $now AS Timestamp; DECLARE $live AS Timestamp;
          SELECT kind,subject,material,CAST(recorded AS Utf8) AS recorded
          FROM activity_events VIEW idx_recorded WHERE recorded >= $floor AND recorded <= $now AND (recorded < $end OR recorded >= $live) AND kind LIKE "aud_%"
          ORDER BY recorded LIMIT 40001;
          SELECT CAST(recorded AS Utf8) AS recorded FROM activity_events VIEW idx_recorded
          WHERE kind="aud_page" ORDER BY recorded LIMIT 1;
          SELECT CAST(COUNT_IF(created_at >= $start AND created_at < $end) AS Utf8) AS registrations,
            CAST(COUNT_IF(created_at >= $pstart AND created_at < $pend) AS Utf8) AS previous
          FROM users WHERE created_at < $end;`, params);
        const counts = {registrations:Number(registrations[0].registrations),previous:range.previousStart===null ? null : Number(registrations[0].previous)};
        if (rows.length > 40000) return {range,started:first[0]?.recorded || null,tooMany:true,totals:{registrations:counts.registrations}};
        return aggregate(rows,range,counts,now,first[0]?.recorded);
      });
    },
    metrics(start, end) {
      return tx("metrics", RO, async session => {
        const params = { $start: V.timestamp(start), $end: V.timestamp(end), $previous: V.timestamp(new Date(+start - (end - start))) };
        const [registrations, counts, popular, returning] = await run(session, `DECLARE $start AS Timestamp; DECLARE $end AS Timestamp; DECLARE $previous AS Timestamp;
          $period = SELECT kind,subject,material FROM activity_events VIEW idx_recorded WHERE recorded >= $start AND recorded < $end;
          $active = SELECT DISTINCT subject FROM $period WHERE subject != "";
          $before = SELECT DISTINCT subject FROM activity_events VIEW idx_recorded WHERE recorded >= $previous AND recorded < $start AND subject != "";
          SELECT CAST(COUNT(*) AS Utf8) AS total FROM users WHERE created_at >= $start AND created_at < $end;
          SELECT kind,CAST(COUNT(*) AS Utf8) AS total FROM $period GROUP BY kind;
          SELECT material,CAST(COUNT(*) AS Utf8) AS total FROM $period WHERE material != "" GROUP BY material ORDER BY COUNT(*) DESC LIMIT 20;
          SELECT CAST((SELECT COUNT(*) FROM $active) AS Utf8) AS active, CAST((SELECT COUNT(*) FROM $before) AS Utf8) AS cohort,
          CAST((SELECT COUNT(*) FROM $before AS b INNER JOIN $active AS a ON a.subject=b.subject) AS Utf8) AS returned;`, params);
        return { registrations: Number(registrations[0].total), counts, popular, ...returning[0] };
      });
    },
    recentAudit() {
      return tx("recentAudit", RO, async session => {
        const [rows] = await run(session, "SELECT action,target,CAST(created_at AS Utf8) AS recorded FROM admin_audit ORDER BY created_at DESC LIMIT 20;");
        return rows;
      });
    },
    fileGrantsForBackup(ref) {
      return tx("fileGrantsForBackup",RO,async s => {
        const [rows] = await run(s,"DECLARE $ref AS Utf8; SELECT user_id AS id,allowed,revision FROM file_grants WHERE ref=$ref;",{$ref:V.utf8(ref)});
        return rows;
      });
    },
    getFileGrant(ref, user) {
      return tx("fileGrant", RO, async session => {
        const [rows] = await run(session, "DECLARE $ref AS Utf8; DECLARE $user AS Utf8; SELECT allowed,revision FROM file_grants WHERE ref=$ref AND user_id=$user;",
          { $ref: V.utf8(ref), $user: V.utf8(user) });
        return rows[0] || null;
      });
    },
    setFileGrant(ref, user, allowed, revision, actor) {
      return tx("setFileGrant", RW, async session => {
        const key = { $ref: V.utf8(ref), $user: V.utf8(user) };
        const [rows] = await run(session, "DECLARE $ref AS Utf8; DECLARE $user AS Utf8; SELECT allowed,revision FROM file_grants WHERE ref=$ref AND user_id=$user;", key);
        const row = rows[0];
        if (row?.revision === revision + 1 && row.allowed === allowed) return row;
        if ((row?.revision || 0) !== revision) throw new HttpError(409, "grant_changed");
        await run(session, `DECLARE $ref AS Utf8; DECLARE $user AS Utf8; DECLARE $allowed AS Bool; DECLARE $rev AS Uint32;
          UPSERT INTO file_grants (ref,user_id,allowed,revision) VALUES ($ref,$user,$allowed,$rev);`,
          { ...key, $allowed: V.bool(allowed), $rev: V.uint32(revision + 1) });
        await audit(session, actor, allowed ? "grant_file" : "revoke_file", ref + "/" + user);
        return { allowed, revision: revision + 1 };
      });
    },
    getAccountState: id => tx("accountState", RO, session => state(session, id)),
    touchAccount(id, now) {
      return tx("touchAccount",RW,async s => {
        const key = {$id:V.utf8(id)};
        const [recent] = await run(s,`DECLARE $id AS Utf8; DECLARE $since AS Timestamp;
          SELECT user_id FROM account_activity WHERE user_id=$id AND seen>$since;`,
          {...key,$since:V.timestamp(new Date(now - 300000))});
        if (!recent.length) await run(s,`DECLARE $id AS Utf8; UPSERT INTO account_activity (user_id,seen) VALUES ($id,CurrentUtcTimestamp());`,key);
      });
    },
    async listAccounts(query, after, ownerId, role, status) {
      return tx("listAccounts", RO, async session => {
        const [rows] = await run(session, `DECLARE $q AS Utf8; DECLARE $after AS Utf8; DECLARE $role AS Utf8; DECLARE $status AS Utf8; DECLARE $owner AS Utf8;
          SELECT CAST(a.seen AS Utf8) AS seen,u.id AS id,u.name AS name,CAST(u.created_at AS Utf8) AS created,s.role AS role,s.status AS status,s.revision AS revision
          FROM users AS u LEFT JOIN account_admin_state AS s ON u.id=s.user_id
          LEFT JOIN account_activity AS a ON u.id=a.user_id
          WHERE ($status="" OR $status=COALESCE(s.status,"active")) AND ($role="" OR $role=IF(u.id=$owner,"owner",COALESCE(s.role,"member")))
          AND u.id > $after AND ($q="" OR u.id=$q OR String::Contains(COALESCE(u.name,""),$q))
          ORDER BY u.id LIMIT 41;`, { $q: V.utf8(query), $after: V.utf8(after),$owner:V.utf8(ownerId),$role:V.utf8(role),$status:V.utf8(status) });
        const items = rows.slice(0, 40).map(r => ({
          id: r.id, name: r.name, created: r.created, seen:r.seen || null, role: r.id === ownerId ? "owner" : r.role || "member",
          status: r.status || "active", revision: r.revision || 0
        }));
        return { items, next: rows.length > 40 ? items.at(-1).id : null };
      });
    },
    async setAccountState(id, actor, next) {
      return tx("setAccountState", RW, async session => {
        if (!await readUser(session, id)) throw new HttpError(404, "not_found");
        const old = await state(session, id);
        if (old.role === next.role && old.status === next.status && old.revision === next.revision + 1) return { revision: old.revision };
        if (old.revision !== next.revision) throw new HttpError(409, "account_changed");
        await run(session, `DECLARE $id AS Utf8; DECLARE $role AS Utf8; DECLARE $status AS Utf8; DECLARE $rev AS Uint32;
          UPSERT INTO account_admin_state (user_id,role,status,revision) VALUES ($id,$role,$status,$rev);`,
          { $id: V.utf8(id), $role: V.utf8(next.role), $status: V.utf8(next.status), $rev: V.uint32(old.revision + 1) });
        await audit(session, actor, "account:" + next.role + ":" + next.status, id);
        return { revision: old.revision + 1 };
      });
    }
  };
}
module.exports = { createAdminStore };
