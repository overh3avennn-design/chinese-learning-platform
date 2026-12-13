const test = require("node:test");
const assert = require("node:assert/strict");
const {issue,check} = require("../src/admin-confirm");
test("confirmation binds actor, content, target, verb and short expiry",() => {
  const secret="a".repeat(48), now=Date.now(), target="/admin/v1/settings",payload={revision:2,value:{maintenance:true}};
  const token=issue("a","owner",{method:"PUT",target,payload},secret,now).token;
  const req={method:"PUT",path:target}, body={...payload,confirmation:token};
  check("a","owner",req,body,secret,now);
  for (const [actor,path,b,time] of [["b",target,body,now],["a","/admin/v1/ai",body,now],["a",target,{...body,revision:3},now],["a",target,body,now+130000]])
    assert.throws(()=>check(actor,"owner",{...req,path},b,secret,time),{status:409});
});
