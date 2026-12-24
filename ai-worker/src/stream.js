import {kopecks,validGeneration} from "./cost.js";
// Polza SSE → ограниченный поток NDJSON. В браузер уходят только текст и статус.
export async function readCompletion(body, onDelta, onUsage) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal:true});
  let buffer = "", data = [], finish, size = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) throw Error("missing_done");
      if ((size += value.length) > 4 * 1024 * 1024) throw Error("stream_limit");
      buffer += decoder.decode(value, {stream:true});
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0,end).replace(/\r$/, "");
        buffer = buffer.slice(end+1);
        if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        if (line || !data.length) continue;
        const event = data.join("\n");
        data = [];
        if (event === "[DONE]") {
          if (!["stop","length"].includes(finish)) throw Error("missing_finish");
          return finish;
        }
        const frame = JSON.parse(event);
        if (validGeneration(frame.id)) onUsage({generationId:frame.id});
        if (frame.error) throw Error("model_error");
        const choice = frame.choices?.[0];
        if (choice?.finish_reason) finish = choice.finish_reason;
        // A running total in an intermediate event is not a final receipt.
        if (frame.usage && finish) onUsage({cost_rub:frame.usage.cost_rub,completion_tokens:frame.usage.completion_tokens});
        const delta = choice?.delta?.content;
        if (typeof delta === "string" && delta) onDelta(delta);
      }
    }
  } finally {
    reader.cancel().catch(()=>{});
  }
}

export function streamChat({request, ctx, cors, log, started, generate, settle, lookup, holdOpen, track, explanation}) {
  const abort = new AbortController();
  let readerClosed = false;
  const cancel = () => abort.abort();
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      request.signal?.addEventListener("abort", cancel, {once:true});
      if (request.signal?.aborted) cancel();
      function send(frame) {
        if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(frame)+"\n"));
      }
      async function run() {
        let usage = {}, error = "", length = 0, visible = false;
        const start = Date.now();
        function publish(value) {
          log.firstSectionMs ??= Date.now()-started;
          send({explanation:value});
        }
        try {
          if (abort.signal.aborted) {
            usage = {cost_rub:0};
            throw Error("cancelled");
          }
          const finish = await generate(abort.signal, delta => {
            if ((length += delta.length) > 20000) throw Error("answer_limit");
            if (delta.trim()) visible = true;
            log.ttftMs ??= Date.now()-start;
            log.firstDeltaMs ??= Date.now()-started;
            if (explanation) explanation.push(delta, publish);
            else send({delta});
          }, value => {
            if (value.generationId && !usage.generationId && track)
              track(value.generationId).catch(()=>{ log.trackFailed=true; });
            usage = {...usage,...value};
          });
          if (!visible) throw Error("empty");
          if (explanation) explanation.finish(finish, publish);
          if (!explanation || !holdOpen) send({done:true,truncated:finish==="length"});
        } catch {
          error = abort.signal.aborted ? "cancelled" : "stream_failed";
          send({error});
        } finally {
          request.signal?.removeEventListener("abort",cancel);
          if (!readerClosed && !holdOpen) controller.close();
          log.generationMs = Date.now()-start;
          if (Number.isSafeInteger(usage.completion_tokens))
            log.tokensPerSecond = Math.round(1000*usage.completion_tokens/Math.max(1,log.generationMs));
          const time = Date.now();
          let charge = kopecks(usage.cost_rub);
          const id = usage.generationId;
          const post = () => settle(charge, error || (charge === null ? "unknown_cost" : ""),id);
          async function persist() {
            try { await post(); }
            catch {
              try { await post(); }
              catch { log.settleFailed = true; }
            }
          }
          // Persist the link before looking up a receipt, even if the gateway is interrupted.
          await persist();
          if (charge === null && id) {
            charge = await lookup(id);
            if (charge !== null) await persist();
          }
          const known = charge !== null;
          if (!readerClosed && holdOpen) {
            if (explanation && !error) {
              // Timings only. Do not expose the prompt, generation ID or receipt.
              const {reserveMs,providerHeadersMs,ttftMs,firstSectionMs,generationMs} = log;
              send({done:true,timing:{reserveMs,providerHeadersMs,ttftMs,firstSectionMs,
                generationMs,settleMs:Date.now()-time}});
            }
            controller.close();
          }
          console.log(JSON.stringify({event:"ai_stream",...log,error,known,settleMs:Date.now()-time}));
        }
      }
      const work = run();
      ctx?.waitUntil(work);
    },
    cancel() { readerClosed = true; cancel(); }
  });
  return new Response(body,{headers:{...cors,"Content-Type":"application/x-ndjson; charset=utf-8",
    "Cache-Control":"no-store, no-transform","X-Accel-Buffering":"no","Vary":"Origin"}});
}
