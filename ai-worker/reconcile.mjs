import {budget} from './src/index.js';
import {confirmedCost} from './src/cost.js';

// One bounded pass. No model calls, identifiers, response bodies or credentials in logs.
export async function reconcile(env, limit=50) {
  const {items} = await budget(env,"pending",{});
  let confirmed = 0;
  // Sample on background passes so pending provider records cannot block later receipts.
  const selected = limit===1 && items.length ? [items[Math.floor(Math.random()*items.length)]] : items;
  for (const {id,generation} of selected) {
    const cost = await confirmedCost(env,generation);
    if (cost === null) continue;
    await budget(env,"settle",{requestId:id,generationId:generation,cost,error:"reconciled"});
    confirmed++;
  }
  return {checked:selected.length,confirmed};
}

import {pathToFileURL} from 'node:url';
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  for (const key of ["QWEN_BASE_URL","BUDGET_API"])
    if(new URL(process.env[key]).protocol!=="https:") throw Error("HTTPS required");
  console.log(await reconcile(process.env));
}
