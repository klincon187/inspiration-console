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
        "User-Agent": "Mozilla/5.0 (compatible; ArchiveScraper/1.1)",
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

function pickBestFromSrcset(srcset = "", baseUrl) {
  if (!srcset) return null;
  let bestUrl = null;
  let bestScore = -1;

  for (const part of srcset.split(",")) {
    const tokens = part.trim().split(/\s+/);
    if (!tokens[0]) continue;
    const descriptor = tokens[1] || "1x";
    let score = 1;
    if (descriptor.endsWith("w")) score = parseFloat(descriptor) || 1;
    else if (descriptor.endsWith("x")) score = (parseFloat(descriptor) || 1) * 1000;

    try {
      const resolved = new URL(tokens[0], baseUrl).toString();
      if (score > bestScore) {
        bestScore = score;
        bestUrl = resolved;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return bestUrl;
}

function upgradeWikimediaThumb(url) {
  // Turns e.g. /thumb/.../800px-File.jpg into /thumb/.../1600px-File.jpg
  return url.replace(
    /(upload\.wikimedia\.org\/wikipedia\/[^/]+\/thumb\/[^/]+\/[^/]+\/)(\d+)px-([^/]+)$/i,
    (_, prefix, width, file) => {
      const w = parseInt(width, 10);
      if (Number.isNaN(w) || w >= 1600) return `${prefix}${width}px-${file}`;
      return `${prefix}1600px-${file}`;
    }
  );
}

function isLowValueImage(url) {
  return /(favicon|apple-touch-icon|sprite|logo[-_]?icon|avatar|emoji|tracking|pixel|spacer|1x1|\.svg|\.ico)(\?|&|$)/i.test(url);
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

  const ranked = new Map(); // url -> priority score

  const addCandidate = (raw, score) => {
    if (!raw || raw.startsWith("data:") || raw.startsWith("blob:")) return;
    try {
      let resolved = new URL(raw.trim(), baseUrl).toString();
      if (isLowValueImage(resolved)) return;
      resolved = upgradeWikimediaThumb(resolved);

      // Penalize obvious tiny width params in query strings
      const wParam = resolved.match(/[?&](?:w|width|resize|fit)=([0-9]+)/i);
      if (wParam && parseInt(wParam[1], 10) < 400) score -= 40;

      const prev = ranked.get(resolved) ?? -Infinity;
      if (score > prev) ranked.set(resolved, score);
    } catch {
      // ignore malformed URLs
    }
  };

  // 1. Social/OpenGraph hero images
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|twitter:image)["'][^>]+content=["']([^"']+)["']/gi)) {
    addCandidate(m[1], 100);
  }

  // 2. <img> tags (prefer srcset largest, then lazy-load attrs, then src)
  for (const m of html.matchAll(/<img[^>]+>/gi)) {
    const tag = m[0];
    const widthAttr = parseInt((tag.match(/\bwidth=["']?(\d+)/i) || [])[1] || "0", 10);
    const heightAttr = parseInt((tag.match(/\bheight=["']?(\d+)/i) || [])[1] || "0", 10);
    if ((widthAttr && widthAttr < 180) || (heightAttr && heightAttr < 180)) continue;

    const srcset = (tag.match(/\bsrcset=["']([^"']+)["']/i) || [])[1];
    const bestSrcset = pickBestFromSrcset(srcset, baseUrl);
    if (bestSrcset) addCandidate(bestSrcset, 90);

    for (const attr of ["data-large-file", "data-orig-file", "data-original", "data-src", "src"]) {
      const val = (tag.match(new RegExp(`\\b${attr}=["']([^"']+)["']`, "i")) || [])[1];
      if (val) addCandidate(val, attr === "src" ? 50 : 75);
    }
  }

  const images = Array.from(ranked.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([u]) => u)
    .slice(0, 30);

  return { title, description, images };
}
