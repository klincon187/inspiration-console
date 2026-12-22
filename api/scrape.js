export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(200).end();

  const rawUrl = req.query.url;
  if (!rawUrl) return res.status(400).json({ error: "Missing ?url=" });

  let target;
  try {
    target = new URL(rawUrl);
    if (!["http:", "https:"].includes(target.protocol)) {
      return res.status(400).json({ error: "Only http/https URLs allowed" });
    }
  } catch {
    return res.status(400).json({ error: "Invalid URL" });
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    const response = await fetch(target.toString(), {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; ArchiveScraper/1.0)",
        "Accept": "text/html,application/xhtml+xml"
      }
    });
    clearTimeout(timeout);

    if (!response.ok) {
      return res.status(502).json({ error: `Upstream HTTP ${response.status}` });
    }

    const html = await response.text();
    const data = parseHtmlMetadata(html, target.toString());
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message || "Scrape failed" });
  }
}

function parseHtmlMetadata(html, baseUrl) {
  const clean = (s = "") =>
    s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? clean(titleMatch[1]) : baseUrl;

  const descMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i);
  const description = descMatch ? clean(descMatch[1]) : "";

  const candidates = new Set();

  const addUrl = (u) => {
    if (!u || u.startsWith("data:") || u.startsWith("blob:")) return;
    try {
      const resolved = new URL(u.trim(), baseUrl).toString();
      if (/\.(svg|ico)(\?|$)/i.test(resolved)) return;
      candidates.add(resolved);
    } catch {
      // ignore malformed URLs
    }
  };

  // Prioritize OpenGraph / Twitter images first
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/gi)) {
    addUrl(m[1]);
  }

  // Collect <img> src and data-src
  for (const m of html.matchAll(/<img[^>]+>/gi)) {
    const tag = m[0];
    const src =
      (tag.match(/\bsrc=["']([^"']+)["']/i) || [])[1] ||
      (tag.match(/\bdata-src=["']([^"']+)["']/i) || [])[1];
    addUrl(src);
  }

  return {
    title,
    description,
    images: Array.from(candidates).slice(0, 24)
  };
}
