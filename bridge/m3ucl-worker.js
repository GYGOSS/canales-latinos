/**
 * Cloudflare Worker: puente de solo lectura para M3U.CL.
 * Desplegar como Worker y configurar su URL en Render mediante
 * M3UCL_BRIDGE_URL (por ejemplo: https://<worker>.<subdominio>.workers.dev/latam.m3u).
 *
 * No es un proxy abierto: solo consulta la lista LATAM fija de M3U.CL.
 */
const SOURCE = "https://m3u.cl/lista/LATAM.m3u";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }
    if (request.method !== "GET" || url.pathname !== "/latam.m3u") {
      return new Response("Not found", { status: 404 });
    }

    try {
      const upstream = await fetch(SOURCE, {
        headers: {
          "Accept": "application/vnd.apple.mpegurl, audio/x-mpegurl, application/x-mpegURL, */*",
          "User-Agent": "Mozilla/5.0 (compatible; CanalesLatinosBridge/1.0)",
          "Referer": "https://m3u.cl/"
        },
        cf: { cacheTtl: 300, cacheEverything: true }
      });

      if (!upstream.ok) {
        return new Response("M3U.CL upstream HTTP " + upstream.status, {
          status: 502,
          headers: {
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
            "X-Bridge-Upstream-Status": String(upstream.status)
          }
        });
      }

      const body = await upstream.text();
      if (!body.trimStart().startsWith("#EXTM3U")) {
        return new Response("La respuesta de M3U.CL no es una lista M3U válida.", {
          status: 502,
          headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
        });
      }

      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          "Access-Control-Allow-Origin": "*",
          "X-Bridge-Source": "M3U.CL"
        }
      });
    } catch (error) {
      return new Response("Bridge fetch failed: " + (error?.message || "unknown error"), {
        status: 502,
        headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
      });
    }
  }
};
