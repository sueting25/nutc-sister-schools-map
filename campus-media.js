const wikiCache = new Map();

async function fetchWikiSummary(domain, title) {
  if (!title) return null;
  const cacheKey = `${domain}:${title}`;
  if (wikiCache.has(cacheKey)) return wikiCache.get(cacheKey);

  try {
    const url = `https://${domain}/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      wikiCache.set(cacheKey, null);
      return null;
    }
    const data = await res.json();
    const imgUrl = data?.originalimage?.source || data?.thumbnail?.source || null;
    const result = imgUrl
      ? {
          url: imgUrl,
          extract: data?.extract || '',
          pageUrl: data?.content_urls?.desktop?.page || ''
        }
      : null;
    wikiCache.set(cacheKey, result);
    return result;
  } catch {
    wikiCache.set(cacheKey, null);
    return null;
  }
}

export async function resolveCampusPhoto(school) {
  if (school.localPhoto) {
    return { source: 'local', url: school.localPhoto };
  }

  // Try English Wikipedia first via curated wikiTitle, then fallback to Chinese Wikipedia by Chinese school name
  const enData = await fetchWikiSummary('en.wikipedia.org', school.wikiTitle);
  if (enData?.url) {
    return { source: 'wiki', url: enData.url, pageUrl: enData.pageUrl };
  }

  const zhTitle = school.nameZh.replace(/（.*?）/g, '').trim();
  const zhData = await fetchWikiSummary('zh.wikipedia.org', zhTitle);
  if (zhData?.url) {
    return { source: 'wiki', url: zhData.url, pageUrl: zhData.pageUrl };
  }

  return null;
}

export function buildSatelliteEmbedUrl(school) {
  const query = `${school.nameEn || school.nameZh}, ${school.cityEn || school.cityZh}, ${school.countryEn || school.countryZh}`;
  return `https://maps.google.com/maps?q=${encodeURIComponent(query)}&t=k&z=16&output=embed`;
}

export function buildGoogleMapsLink(school) {
  const query = `${school.nameEn || school.nameZh}, ${school.countryEn || school.countryZh}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}
