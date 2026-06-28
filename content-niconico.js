chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.type !== 'GET_VIDEO_DATA') return;

  (async () => {
    const url = window.location.href;

    // タイトル・投稿者・投稿日は #js-initial-watch-data の data-api-data 属性から取得する。
    // サムネイルはこのJSON内に見つからなかったため、og:imageメタタグから取得する(動作確認済み)。
    let apiData = {};
    try {
      const raw = document.querySelector('#js-initial-watch-data')?.getAttribute('data-api-data');
      if (raw) apiData = JSON.parse(raw);
    } catch {}

    const title =
      apiData?.video?.title?.trim() ||
      document.querySelector('meta[property="og:title"]')?.content?.trim() ||
      document.title.replace(/\s*-\s*ニコニコ動画$/, '').trim();

    const channel =
      apiData?.channel?.name?.trim() ||
      apiData?.owner?.nickname?.trim() ||
      '';

    const publishDate = (apiData?.video?.registeredAt || '').slice(0, 10);

    const thumbnailUrl = document.querySelector('meta[property="og:image"]')?.content || '';

    const matchedSelector = apiData?.video ? 'js-initial-watch-data' : 'meta fallback';

    sendResponse({ title, url, channel, publishDate, thumbnailUrl, matchedSelector });
  })();

  return true;
});
