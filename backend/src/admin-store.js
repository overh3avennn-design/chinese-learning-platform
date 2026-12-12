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
    async listAccounts(query, after, ownerId) {
      return tx("listAccounts", RO, async session => {
        const [rows] = await run(session, `DECLARE $q AS Utf8; DECLARE $after AS Utf8;
          SELECT u.id AS id,u.name AS name,CAST(u.created_at AS Utf8) AS created,s.role AS role,s.status AS status,s.revision AS revision
          FROM users AS u LEFT JOIN account_admin_state AS s ON u.id=s.user_id
          WHERE u.id > $after AND ($q="" OR u.id=$q OR String::Contains(COALESCE(u.name,""),$q))
          ORDER BY u.id LIMIT 41;`, { $q: V.utf8(query), $after: V.utf8(after) });
        const items = rows.slice(0, 40).map(r => ({
          id: r.id, name: r.name, created: r.created, role: r.id === ownerId ? "owner" : r.role || "member",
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
