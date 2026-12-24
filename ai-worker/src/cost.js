// The history endpoint returns decimal RUB strings, SSE may send numbers.
export function kopecks(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(\d{1,8})(?:\.(\d{1,18}))?$/.exec(String(value));
  if (!match) return null;
  const fraction = (match[2] || "").padEnd(2,"0");
  const amount = Number(match[1])*100 + Number(fraction.slice(0,2)) + Number(/[1-9]/.test(fraction.slice(2)));
  return amount <= 1e9 ? amount : null;
}

export const validGeneration = id => typeof id === "string" && /^gen[_-][a-zA-Z0-9_-]{1,120}$/.test(id);

// Never infer a refund from a transport error, missing record or pending status.
export async function confirmedCost(env, id) {
  if (!validGeneration(id)) return null;
  const url = env.QWEN_BASE_URL.replace(/\/+$/,"") + "/history/generations/" + id;
  try {
    const response = await fetch(url,{headers:{Authorization:"Bearer "+env.QWEN_API_KEY},
      redirect:"error",signal:AbortSignal.timeout(3000)});
    if (!response.ok) { await response.body?.cancel(); return null; }
    const record = await response.json();
    if (record.id !== id || !["completed","failed","cancelled"].includes(record.status)) return null;
    return kopecks(record.clientCost);
  } catch { return null; }
}
