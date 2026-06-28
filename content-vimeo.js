chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.type !== 'GET_VIDEO_DATA') return;

  (async () => {
    const url = window.location.href;

    // タイトル・投稿者・投稿日・サムネイルはすべて application/ld+json の VideoObject から取得する。
    // og:タグより網羅的で、Niconicoのようなメタタグへのフォールバックも不要なほど信頼できる。
    let videoObject = null;
    try {
      const scripts = [...document.querySelectorAll('script[type="application/ld+json"]')];
      for (const script of scripts) {
        const json = JSON.parse(script.textContent);
        const graph = json['@graph'] || [json];
        const found = graph.find(node => node && node['@type'] === 'VideoObject');
        if (found) { videoObject = found; break; }
      }
    } catch {}

    const title =
      videoObject?.name?.trim() ||
      document.querySelector('meta[property="og:title"]')?.content?.trim() ||
      document.title.trim();

    const channel = videoObject?.author?.name?.trim() || '';

    const publishDate = (videoObject?.uploadDate || videoObject?.dateCreated || '').slice(0, 10);

    const rawThumbnail = videoObject?.thumbnailUrl;
    const thumbnailUrl =
      (Array.isArray(rawThumbnail) ? rawThumbnail[0] : rawThumbnail) ||
      document.querySelector('meta[property="og:image"]')?.content ||
      '';

    const matchedSelector = videoObject ? 'ld+json VideoObject' : 'meta fallback';

    sendResponse({ title, url, channel, publishDate, thumbnailUrl, matchedSelector });
  })();

  return true;
});
