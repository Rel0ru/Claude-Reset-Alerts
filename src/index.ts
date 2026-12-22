import { render, status } from "./page.ts";
import { run } from "./watch.ts";

export default {
  async scheduled(controller, env) {
    await run(env, controller.scheduledTime);
  },

  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    if (pathname !== "/" && pathname !== "/health") return new Response("Not found", { status: 404 });
    const now = Date.now();
    const s = await status(env.DB, now);
    if (pathname === "/health") {
      return Response.json({ ok: s.ok, lastCheck: s.lastCheck, live: s.live.length, sources: s.sources }, { status: s.ok ? 200 : 503 });
    }
    return new Response(render(s, now), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        "referrer-policy": "no-referrer",
      },
    });
  },
} satisfies ExportedHandler<Env>;
