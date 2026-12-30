import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
app.use((req, res, next) => { res.set("Access-Control-Allow-Origin", "*"); res.set("Access-Control-Allow-Methods", "GET, OPTIONS"); res.set("Access-Control-Allow-Headers", "Content-Type"); if (req.method === "OPTIONS") return res.sendStatus(204); next(); });
const PORT = process.env.PORT || 7000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHANNELS = JSON.parse(fs.readFileSync(path.join(__dirname, "channels.json"), "utf8"));
const SOURCES = [
  { id: "nexo", name: "NexoTV", base: process.env.NEXOTV_BASE || "https://263f84288ddb-nexotv.baby-beamup.club/enc:0bV9LrR2ceZGZwznwbKiosTh1dZJ6USxZpDvKsq3sStZ9uAC51UTWA7NN_qFO9_XD5Iw-FtqX-X7-k9CeB-B1IiTJzTMeNia_1cj19H7FodSKEUnA8Y5YX7rem8Ca-7Pk91cTsn9", catalog: "iptv_channels" },
  { id: "auto", name: "Auto-Scraper", base: process.env.AUTOSCRAPER_BASE || "https://vm-oracle.duckdns.org", catalog: "iptv-todos" }
];

const IPTV_ORG_PLAYLISTS = [
  "https://iptv-org.github.io/iptv/regions/latam.m3u",
  "https://iptv-org.github.io/iptv/regions/hispam.m3u",
  "https://iptv-org.github.io/iptv/regions/lac.m3u",
  "https://iptv-org.github.io/iptv/streams/us.m3u"
];
const iptvOrgCache = { expiresAt: 0, entries: [] };
const iptvOrgEntries = new Map();
const EXTERNAL_SOURCES = [
  { id:"nexus", name:"IPTV Nexus", kind:"m3u", url:"https://dearbulut.github.io/iptv/playlists/index.m3u" },
  { id:"m3ucl", name:"M3U.CL", kind:"m3u", url:process.env.M3UCL_BRIDGE_URL || "https://m3u.cl/lista/LATAM.m3u" },
  { id:"teleonline", name:"Teleonline", kind:"json", url:"https://teleonline.github.io/listas/tv.json" }
];
const externalCache = { expiresAt:0, entries:[] };
const isGeoBlocked = (...values) => values.some(value => /geo[\s_-]*blocked/i.test(String(value || "")));
const normalize = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
const aliases = new Map();
const approvedNames = [];
for (const [category, names] of Object.entries(CHANNELS)) {
  for (const name of names) {
    aliases.set(normalize(name), { category, canonical: name });
    approvedNames.push({ category, canonical: name, key: normalize(name) });
  }
}
aliases.set(normalize("DirecTV Sports"), {category:"Deportes",canonical:"DirecTV Sports / DSports"});
aliases.set(normalize("DSports"), {category:"Deportes",canonical:"DirecTV Sports / DSports"});

// Variantes conocidas que pertenecen al mismo canal principal.
// Se conservan como entradas independientes; solo se agrupan bajo el nombre
// principal para que no desaparezcan del catálogo.
for (const variant of ["Cinemax Classics", "Cinemax Hits", "Cinemax Latin America", "Cinemax Latinoamerica"]) {
  aliases.set(normalize(variant), { category:"Películas y series", canonical:"Cinemax" });
}

// Reconoce variantes regionales aunque el proveedor escriba "Latin America",
// "Latinoamérica" o "Latinoamerica" (con o sin espacios, tildes o signos).
// Solo se acepta cuando el nombre empieza por un canal de la lista aprobada;
// así se evitan coincidencias accidentales como canales locales Canal 56.
function resolveChannel(name) {
  const key = normalize(name);
  const exact = aliases.get(key);
  if (exact) return exact;
  const regional = approvedNames
    .filter(item => key.startsWith(item.key))
    .sort((a, b) => b.key.length - a.key.length);
  for (const item of regional) {
    const suffix = key.slice(item.key.length);
    if (suffix.includes("latinamerica") || suffix.includes("latinoamerica")) {
      return { category: item.category, canonical: item.canonical };
    }
  }
  return null;
}
const urlFor = (base, resource, type, id) => base.replace(/\/$/, "") + "/" + resource + "/" + type + "/" + encodeURIComponent(id) + ".json";
async function json(url) {
  const r = await fetch(url, { headers: { "User-Agent": "CanalesLatinos-Stremio/1.0", "Accept": "application/json" }, signal: AbortSignal.timeout(18000) });
  if (!r.ok) throw new Error("HTTP " + r.status + " en " + new URL(url).host);
  return r.json();
}
function catalogUrl(source, skip = 0) {
  const baseUrl = urlFor(source.base, "catalog", "tv", source.catalog);
  return skip ? baseUrl.replace(/\.json$/, "/skip=" + skip + ".json") : baseUrl;
}
async function getCatalog(source, skip = 0) {
  // Stremio addons encode pagination in the path, not in a query string.
  return json(catalogUrl(source, skip));
}

// Recorre todas las páginas del catálogo de origen. No presupone un tamaño
// fijo de página y se detiene si el proveedor ignora "skip" y repite resultados.
const sourceCatalogCache = new Map();
async function getAllCatalog(source) {
  const cached = sourceCatalogCache.get(source.id);
  if (cached && cached.expiresAt > Date.now()) return cached.metas;

  const all = [];
  const seenPages = new Set();
  let skip = 0;

  for (let page = 0; page < 100; page++) {
    const result = await getCatalog(source, skip);
    const metas = Array.isArray(result.metas) ? result.metas : [];
    if (metas.length === 0) break;

    const pageKey = metas.map(meta => meta.id || meta.name || "").join("|");
    if (seenPages.has(pageKey)) break;
    seenPages.add(pageKey);

    // Keep repeated channel entries as requested; only stop if the provider
    // returns an identical page again, to avoid an endless pagination loop.
    for (const meta of metas) if (meta.id) all.push(meta);

    skip += metas.length;
  }

  sourceCatalogCache.set(source.id, { metas: all, expiresAt: Date.now() + 60_000 });
  return all;
}

async function fetchExternalSource(source) {
  const baseHeaders = {
    "User-Agent": "CanalesLatinos/1.0",
    "Accept": source.kind === "json" ? "application/json" : "*/*"
  };
  const attempts = source.id === "m3ucl"
    ? [
        { url: source.url, headers: baseHeaders },
        { url: source.url, headers: {
            ...baseHeaders,
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Referer": "https://m3u.cl/",
            "Origin": "https://m3u.cl"
          } },
        { url: source.url.replace("https://m3u.cl/", "https://www.m3u.cl/"), headers: {
            ...baseHeaders,
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Referer": "https://www.m3u.cl/",
            "Origin": "https://www.m3u.cl"
          } }
      ]
    : [{ url: source.url, headers: baseHeaders }];

  let lastError;
  for (const attempt of attempts) {
    try {
      const response = await fetch(attempt.url, {
        headers: attempt.headers,
        signal: AbortSignal.timeout(30000)
      });
      if (response.ok) return response;
      lastError = new Error("HTTP " + response.status);
      if (response.status !== 403 && response.status !== 429) break;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("No se pudo obtener la fuente");
}

function parseM3U(text) {
  const lines = String(text || "").split(/\r?\n/);
  const entries = [];
  let pending = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("#EXTINF:")) {
      const comma = line.indexOf(",");
      const attrs = comma >= 0 ? line.slice(0, comma) : line;
      const display = comma >= 0 ? line.slice(comma + 1).trim() : "";
      const getAttr = key => {
        const match = attrs.match(new RegExp('(?:^|\\s)' + key + '="([^"]*)"', "i"));
        return match ? match[1] : "";
      };
      pending = { name:getAttr("tvg-name") || display, logo:getAttr("tvg-logo"), group:getAttr("group-title"), headers:{} };
    } else if (pending && line.startsWith("#EXTVLCOPT:")) {
      const directive = line.slice("#EXTVLCOPT:".length);
      const split = directive.indexOf("=");
      if (split > 0) {
        const key = directive.slice(0, split).toLowerCase(), value = directive.slice(split + 1);
        if (key === "http-referrer") pending.headers.Referer = value;
        if (key === "http-user-agent") pending.headers["User-Agent"] = value;
      }
    } else if (pending && line && !line.startsWith("#")) {
      try {
        const url = new URL(line);
        if (["http:","https:"].includes(url.protocol)) entries.push({ ...pending, url:url.href });
      } catch {}
      pending = null;
    }
  }
  return entries;
}
async function getIptvOrgEntries() {
  if (iptvOrgCache.expiresAt > Date.now()) return iptvOrgCache.entries;
  const results = await Promise.allSettled(IPTV_ORG_PLAYLISTS.map(async playlist => {
    const response = await fetch(playlist, { headers: { "User-Agent": "CanalesLatinos/1.0" }, signal: AbortSignal.timeout(25000) });
    if (!response.ok) throw new Error("HTTP " + response.status + " al leer IPTV-org");
    return parseM3U(await response.text());
  }));
  const entries = [];
  for (const result of results) if (result.status === "fulfilled") entries.push(...result.value);
  const matched = [];
  for (const entry of entries) {
    if (isGeoBlocked(entry.name, entry.group)) continue;
    const match = resolveChannel(entry.name);
    if (!match) continue;
    const id = Buffer.from(JSON.stringify({ s:"iptvorg", u:entry.url, n:entry.name, c:match.canonical, g:match.category })).toString("base64url");
    // Keep every playlist entry, including repeated URLs and overlapping lists.
    matched.push({
      id, type:"tv", name:entry.name,
      poster:entry.logo || undefined,
      description:"Fuente: IPTV-org · Variante: " + entry.name,
      genres:[match.category]
    });
    iptvOrgEntries.set(id, entry);
  }
  iptvOrgCache.entries = matched;
  iptvOrgCache.expiresAt = Date.now() + 10 * 60_000;
  return matched;
}
async function getExternalEntries() {
  if (externalCache.expiresAt > Date.now()) return externalCache.entries;
  const settled = await Promise.allSettled(EXTERNAL_SOURCES.map(async source => {
    const response = await fetchExternalSource(source);
    if (source.kind === "m3u") return { source, entries:parseM3U(await response.text()) };
    const data = await response.json(), entries = [];
    const visit = value => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { for (const item of value) visit(item); return; }
      if (typeof value.name === "string" && Array.isArray(value.options)) {
        for (const option of value.options) {
          if (!option || typeof option.url !== "string") continue;
          try {
            const url = new URL(option.url);
            if (!["http:","https:"].includes(url.protocol)) continue;
            entries.push({ name:value.name, logo:value.logo || "", url:url.href,
              headers:option.headers && typeof option.headers === "object" ? option.headers : {} });
          } catch {}
        }
        return;
      }
      for (const child of Object.values(value)) visit(child);
    };
    visit(data);
    return { source, entries };
  }));
  const matched = [];
  for (let i=0; i<settled.length; i++) {
    const result=settled[i];
    if (result.status!=="fulfilled") {
      console.error(EXTERNAL_SOURCES[i].name+" no disponible:",result.reason?.message||"error");
      continue;
    }
    const {source,entries}=result.value;
    for (const entry of entries) {
      const match=resolveChannel(entry.name);
      if (!match || !entry.url) continue;
      const id=Buffer.from(JSON.stringify({s:source.id,u:entry.url,n:entry.name,c:match.canonical,g:match.category,l:entry.logo||"",h:entry.headers||{}})).toString("base64url");
      matched.push({id,type:"tv",name:entry.name,poster:entry.logo||undefined,
        description:"Fuente: "+source.name+" · Variante: "+entry.name,genres:[match.category]});
    }
  }
  externalCache.entries=matched;
  externalCache.expiresAt=Date.now()+10*60_000;
  return matched;
}

async function collect() {
  const settled = await Promise.allSettled(SOURCES.map(s => getAllCatalog(s)));
  const found = [];

  for (let i = 0; i < settled.length; i++) {
    const result = settled[i], source = SOURCES[i];
    if (result.status !== "fulfilled") continue;
    const metas = Array.isArray(result.value) ? result.value : [];

    for (const meta of metas) {
      if (source.id === "nexo" && isGeoBlocked(meta.name, meta.description)) continue;
      const match = resolveChannel(meta.name);
      if (!match || !meta.id) continue;

      // Keep every matching catalog entry, even when names repeat or the
      // same channel exists in both providers. Each entry retains its source.
      found.push({
        ...meta,
        id: Buffer.from(JSON.stringify({ s: source.id, i: meta.id })).toString("base64url"),
        type: "tv",
        name: meta.name,
        description: [meta.description, "Fuente: " + source.name].filter(Boolean).join(" · "),
        genres: [match.category]
      });
    }
  }

  try {
    const publicEntries = await getIptvOrgEntries();
    found.push(...publicEntries);
  } catch (e) {
    console.error("IPTV-org no disponible:", e.message);
  }

  try { found.push(...await getExternalEntries()); }
  catch (e) { console.error("Fuentes adicionales no disponibles:",e.message); }
  return found.sort((a,b) => a.name.localeCompare(b.name, "es"));
}

const manifest = {
  id: "community.canaleslatinos",
  version: "1.0.0",
  name: "Canales latinos",
  description: "Catálogo limitado a la lista aprobada. Fuentes: NexoTV, Auto-Scraper, IPTV-org, IPTV Nexus, M3U.CL y Teleonline.",
  resources: ["catalog", "meta", "stream"],
  types: ["tv"],
  catalogs: [{ type:"tv", id:"canales_latinos", name:"Canales latinos", extra:[{ name:"skip", isRequired:false }] }]
};
async function diagnoseExternalSources() {
  return Promise.all(EXTERNAL_SOURCES.map(async source => {
    try {
      const response = await fetchExternalSource(source);
      let entries = [];
      if (source.kind === "m3u") entries = parseM3U(await response.text());
      else {
        const data = await response.json();
        const visit = value => {
          if (!value || typeof value !== "object") return;
          if (Array.isArray(value)) { for (const item of value) visit(item); return; }
          if (typeof value.name === "string" && Array.isArray(value.options)) {
            for (const option of value.options) {
              if (!option || typeof option.url !== "string") continue;
              try { const url = new URL(option.url); if (["http:","https:"].includes(url.protocol)) entries.push({name:value.name,url:url.href}); } catch {}
            }
            return;
          }
          for (const child of Object.values(value)) visit(child);
        };
        visit(data);
      }
      const matched = entries.filter(entry => resolveChannel(entry.name));
      const counts = {};
      for (const entry of matched) counts[entry.name] = (counts[entry.name] || 0) + 1;
      return { source:source.name, url:source.url, kind:source.kind, status:"ok", totalEntries:entries.length, matchedEntries:matched.length, uniqueNames:Object.keys(counts).length, repeatedEntries:Object.values(counts).reduce((sum,count)=>sum+Math.max(0,count-1),0), sample:matched.slice(0,10).map(entry=>entry.name) };
    } catch (error) {
      return { source:source.name, url:source.url, kind:source.kind, status:"error", error:error?.message || String(error), totalEntries:0, matchedEntries:0, uniqueNames:0, repeatedEntries:0, sample:[] };
    }
  }));
}
app.get("/debug/catalog.json", async (_req,res) => {
  const diagnostics = await Promise.all(SOURCES.map(async source => {
    const pages = [];
    const ids = new Set();
    const names = [];
    let skip = 0;
    try {
      for (let page = 0; page < 20; page++) {
        const result = await getCatalog(source, skip);
        const metas = Array.isArray(result.metas) ? result.metas : [];
        pages.push({ page: page + 1, skip, count: metas.length, sample: metas.slice(0, 5).map(m => m.name) });
        for (const meta of metas) {
          if (meta.id) ids.add(meta.id);
          if (meta.name && !isGeoBlocked(meta.name, meta.description) && resolveChannel(meta.name)) names.push(meta.name);
        }
        if (!metas.length || metas.length < 100) break;
        skip += metas.length;
      }
      const nameCounts = {};
      for (const name of names) nameCounts[name] = (nameCounts[name] || 0) + 1;
      return {
        source: source.name,
        catalog: source.catalog,
        pages,
        totalEntries: names.length,
        uniqueIds: ids.size,
        uniqueNames: Object.keys(nameCounts).length,
        repeatedEntries: Object.values(nameCounts).reduce((sum, count) => sum + Math.max(0, count - 1), 0)
      };
    } catch (e) {
      return { source: source.name, catalog: source.catalog, pages, error: e.message, totalEntries: names.length, uniqueIds: ids.size };
    }
  }));
  let iptvOrg;
  try {
    const entries = await getIptvOrgEntries();
    const counts = {};
    for (const entry of entries) counts[entry.name] = (counts[entry.name] || 0) + 1;
    iptvOrg = {
      source: "IPTV-org",
      totalEntries: entries.length,
      uniqueNames: Object.keys(counts).length,
      repeatedEntries: Object.values(counts).reduce((sum, count) => sum + Math.max(0, count - 1), 0),
      sample: entries.slice(0, 10).map(entry => entry.name)
    };
  } catch (e) {
    iptvOrg = { source: "IPTV-org", error: e.message, totalEntries: 0 };
  }
  const externalSources = await diagnoseExternalSources();
  const catalog = await collect();
  res.set("Cache-Control", "no-store");
  res.json({
    diagnosticVersion: "per-source-v3",
    note: "Los conteos indican entradas encontradas; no verifican que los enlaces reproduzcan.",
    diagnostics,
    iptvOrg,
    externalSources,
    matchedApprovedChannels: catalog.length,
    matchedNames: catalog.map(meta => meta.name)
  });
});
app.get("/debug/problem-channels.json", async (_req,res) => {
  const targets = ["adultswim", "bitme", "canal5", "cinemax"];
  const checks = await Promise.all(SOURCES.map(async source => {
    try {
      const metas = await getAllCatalog(source);
      const selected = metas.filter(meta => {
        const n = normalize(meta.name);
        return targets.some(target => n.includes(target) || target.includes(n));
      });
      const entries = await Promise.all(selected.map(async meta => {
        try {
          const result = await json(urlFor(source.base, "stream", "tv", meta.id));
          const streams = Array.isArray(result.streams) ? result.streams : [];
          return {
            channel: meta.name,
            id: meta.id,
            streamCount: streams.length,
            streams: streams.map(stream => ({
              name: stream.name || "Enlace",
              description: stream.description || "",
              urlHost: (() => { try { return new URL(stream.url).host; } catch { return ""; } })(),
              notWebReady: stream.behaviorHints?.notWebReady === true
            }))
          };
        } catch (e) {
          return { channel: meta.name, id: meta.id, streamError: e.message };
        }
      }));
      return { source: source.name, matchedEntries: entries.length, entries };
    } catch (e) {
      return { source: source.name, error: e.message, entries: [] };
    }
  }));
  res.set("Cache-Control", "no-store");
  res.json({ checks });
});
app.get("/debug/iptvorg.json", async (_req,res) => {
  try {
    const entries = await getIptvOrgEntries();
    res.set("Cache-Control", "no-store");
    res.json({
      source: "IPTV-org",
      playlists: IPTV_ORG_PLAYLISTS,
      matchedEntries: entries.length,
      channels: entries.map(entry => ({ name:entry.name, description:entry.description, id:entry.id }))
    });
  } catch (e) {
    res.status(502).json({ source:"IPTV-org", error:e.message, matchedEntries:0 });
  }
});
app.get("/manifest.json", (_req,res) => res.json(manifest));
async function serveCatalogPage(req, res) {
  try {
    const all = await collect();
    const pathSkip = req.params.skip;
    const skip = Math.max(0, Number(pathSkip ?? req.query.skip) || 0);
    res.set("Cache-Control", "public, max-age=120");
    res.json({ metas: all.slice(skip, skip + 100) });
  } catch (e) { res.status(502).json({ metas: [], error: e.message }); }
}
app.get("/catalog/tv/canales_latinos.json", serveCatalogPage);
app.get("/catalog/tv/canales_latinos/skip=:skip.json", serveCatalogPage);
app.get("/meta/tv/:id.json", async (req,res) => {
  try {
    const decoded = JSON.parse(Buffer.from(req.params.id, "base64url").toString("utf8"));
    if (decoded.s === "iptvorg" || EXTERNAL_SOURCES.some(source => source.id === decoded.s)) {
      const source=decoded.s==="iptvorg"?{name:"IPTV-org"}:EXTERNAL_SOURCES.find(item=>item.id===decoded.s);
      return res.json({meta:{id:req.params.id,type:"tv",name:decoded.n,poster:decoded.l||undefined,description:"Fuente: "+source.name,genres:[decoded.g]}});
    }
    const original = await findMeta(decoded);
    if (!original) return res.status(404).json({ meta: null });
    const match = resolveChannel(original.name);
    const source = SOURCES.find(s => s.id === decoded.s);
    res.json({ meta: {
      ...original,
      id: req.params.id,
      type: "tv",
      name: original.name,
      description: [original.description, source ? "Fuente: " + source.name : null].filter(Boolean).join(" · "),
      genres: match ? [match.category] : original.genres
    } });
  } catch { res.status(404).json({ meta: null }); }
});
async function findMeta(decoded) {
  const source = SOURCES.find(s => s.id === decoded.s);
  if (!source) return null;
  const metas = await getAllCatalog(source);
  return metas.find(m => m.id === decoded.i) || null;
}
app.get("/stream/tv/:id.json", async (req,res) => {
  try {
    const decoded = JSON.parse(Buffer.from(req.params.id, "base64url").toString("utf8"));
    if (decoded.s === "iptvorg" || EXTERNAL_SOURCES.some(source => source.id === decoded.s)) {
      const source=decoded.s==="iptvorg"?{name:"IPTV-org"}:EXTERNAL_SOURCES.find(item=>item.id===decoded.s);
      const url=new URL(decoded.u);
      if (!["http:","https:"].includes(url.protocol)||url.hostname==="example.com"||url.hostname.endsWith(".example.com")) return res.json({streams:[]});
      const headers=decoded.h&&typeof decoded.h==="object"?decoded.h:{}, proxyHeaders={};
      if(headers.Referer||headers.referer)proxyHeaders.Referer=headers.Referer||headers.referer;
      if(headers["User-Agent"]||headers["user-agent"])proxyHeaders["User-Agent"]=headers["User-Agent"]||headers["user-agent"];
      return res.json({streams:[{name:decoded.n+" · "+source.name,description:"Fuente: "+source.name,url:url.href,
        ...(Object.keys(proxyHeaders).length?{behaviorHints:{proxyHeaders:{request:proxyHeaders}}}:{})}]});
    }
    const source = SOURCES.find(s => s.id === decoded.s);
    if (!source) return res.json({ streams: [] });

    const result = await json(urlFor(source.base, "stream", "tv", decoded.i));
    const streams = (Array.isArray(result.streams) ? result.streams : [])
      .filter(stream => {
        if (source.id === "nexo" && isGeoBlocked(stream.name, stream.description)) return false;
        try {
          const u = new URL(stream.url);
          return ["http:", "https:"].includes(u.protocol) && u.hostname !== "example.com" && !u.hostname.endsWith(".example.com");
        } catch { return false; }
      })
      .map(stream => ({
        ...stream,
        name: (stream.name || "Enlace") + " · " + source.name,
        description: [source.name, stream.description].filter(Boolean).join(" · ")
      }));

    res.set("Cache-Control", "no-store");
    res.json({ streams });
  } catch (e) {
    res.status(502).json({ streams: [], error: e.message });
  }
});
app.get("/", (_req,res) => res.type("text").send("Canales latinos addon. Manifest: /manifest.json"));
app.listen(PORT, () => console.log("Canales latinos addon en puerto " + PORT));
