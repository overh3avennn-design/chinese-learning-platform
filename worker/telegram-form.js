const WELCOME = [
  "<b>你好！Добро пожаловать в Chineasy.</b>",
  "Это образовательная платформа для изучения китайского языка.",
  "Карточки, словарь, грамматика, подготовка к HSK и библиотека учебных материалов.",
].join("\n\n");

export default {
  async fetch(request, env) {
    if (request.method === "GET" && new URL(request.url).pathname === "/health")
      return Response.json({ ready: Boolean(env.BOT_TOKEN && env.WEBHOOK_SECRET && env.SITE_URL) }, { headers: { "Cache-Control": "no-store" } });
    if (new URL(request.url).pathname !== "/telegram") {
      return new Response(null, { status: 404 });
    }
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    }
    if (!env.WEBHOOK_SECRET || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
      return new Response(null, { status: 403 });
    }

    const update = await request.json().catch(() => null);
    const message = update?.message;
    if (message?.chat?.type !== "private" || !/^\/start(?:@\w+)?(?:\s|$)/.test(message.text || "")) {
      return new Response(null, { status: 200 });
    }

    const sent = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: message.chat.id,
        text: WELCOME,
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "Открыть Chineasy", web_app: { url: env.SITE_URL } }]],
        },
      }),
    }).catch(() => null);

    return new Response(null, { status: sent?.ok ? 200 : 502 });
  },
};
