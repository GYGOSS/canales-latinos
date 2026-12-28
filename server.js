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
const normalize = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
const aliases = new Map();
for (const [category, names] of Object.entries(CHANNELS)) for (const name of names) aliases.set(normalize(name), { category, canonical: name });
aliases.set(normalize("DirecTV Sports"), {category:"Deportes",canonical:"DirecTV Sports / DSports"});
aliases.set(normalize("DSports"), {category:"Deportes",canonical:"DirecTV Sports / DSports"});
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
async function collect() {
  const settled = await Promise.allSettled(SOURCES.map(s => getAllCatalog(s)));
  const grouped = new Map();
  for (let i = 0; i < settled.length; i++) {
    const result = settled[i], source = SOURCES[i];
    if (result.status !== "fulfilled") continue;
    for (const meta of (Array.isArray(result.value) ? result.value : [])) {
      const match = aliases.get(normalize(meta.name));
      if (!match || !meta.id) continue;
      if (!grouped.has(match.canonical)) grouped.set(match.canonical, {
        ...meta, type: "tv", name: match.canonical, genres: [match.category], sourceItems: []
      });
      grouped.get(match.canonical).sourceItems.push({ s: source.id, i: meta.id });
    }
  }
  return [...grouped.values()].map(meta => {
    const items = meta.sourceItems;
    delete meta.sourceItems;
    return { ...meta, id: Buffer.from(JSON.stringify({ items })).toString("base64url") };
  }).sort((a,b) => a.name.localeCompare(b.name, "es"));
}

const manifest = {
  id: "community.canaleslatinos",
  version: "1.0.0",
  name: "Canales latinos",
  description: "Catálogo filtrado exclusivamente a la lista aprobada, usando NexoTV y Auto-Scraper.",
  resources: ["catalog", "meta", "stream"],
  types: ["tv"],
  catalogs: [{ type:"tv", id:"canales_latinos", name:"Canales latinos", extra:[{ name:"skip", isRequired:false }] }]
};
app.get("/debug/catalog.json", async (_req,res) => {
  const diagnostics = await Promise.all(SOURCES.map(async source => {
    const pages = [];
    const ids = new Set();
    let skip = 0;
    try {
      for (let page = 0; page < 20; page++) {
        const result = await getCatalog(source, skip);
        const metas = Array.isArray(result.metas) ? result.metas : [];
        pages.push({ page: page + 1, skip, url: catalogUrl(source, skip), count: metas.length, sample: metas.slice(0, 5).map(m => m.name) });
        if (!metas.length) break;
        const before = ids.size;
        for (const meta of metas) if (meta.id) ids.add(meta.id);
        if (ids.size === before) break;
        skip += metas.length;
      }
      return { source: source.name, catalog: source.catalog, pages, uniqueIds: ids.size };
    } catch (e) {
      return { source: source.name, catalog: source.catalog, pages, error: e.message, uniqueIds: ids.size };
    }
  }));
  const catalog = await collect();
  res.set("Cache-Control", "no-store");
  res.json({ diagnostics, matchedApprovedChannels: catalog.length, matchedNames: catalog.map(m => m.name) });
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
    const items = decoded.items || (decoded.s && decoded.i ? [{ s: decoded.s, i: decoded.i }] : []);
    const originals = await Promise.all(items.map(findMeta));
    const original = originals.find(Boolean);
    if (!original) return res.status(404).json({ meta: null });
    const match = aliases.get(normalize(original.name));
    res.json({ meta: { ...original, id: req.params.id, type: "tv", name: match?.canonical || original.name, genres: match ? [match.category] : original.genres } });
  } catch { res.status(404).json({ meta: null }); }
});
async function findMeta(item) {
  const source = SOURCES.find(s => s.id === item.s);
  if (!source) return null;
  const metas = await getAllCatalog(source);
  return metas.find(m => m.id === item.i) || null;
}
app.get("/stream/tv/:id.json", async (req,res) => {
  try {
    const decoded = JSON.parse(Buffer.from(req.params.id, "base64url").toString("utf8"));
    const items = decoded.items || (decoded.s && decoded.i ? [{ s: decoded.s, i: decoded.i }] : []);
    const settled = await Promise.allSettled(items.map(async item => {
      const source = SOURCES.find(s => s.id === item.s);
      if (!source) return [];
      const result = await json(urlFor(source.base, "stream", "tv", item.i));
      return (Array.isArray(result.streams) ? result.streams : []).map(stream => ({
        ...stream,
        name: (stream.name || "Enlace") + " · " + source.name,
        description: [source.name, stream.description].filter(Boolean).join(" · ")
      }));
    }));
    const streams = settled.flatMap(result => result.status === "fulfilled" ? result.value : []);
    res.set("Cache-Control", "no-store");
    res.json({ streams });
  } catch (e) { res.status(502).json({ streams: [], error: e.message }); }
});
app.get("/", (_req,res) => res.type("text").send("Canales latinos addon. Manifest: /manifest.json"));
app.listen(PORT, () => console.log("Canales latinos addon en puerto " + PORT));
