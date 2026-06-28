chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.type !== 'GET_VIDEO_DATA') return;

  (async () => {
    const title =
      document.querySelector('h1.ytd-watch-metadata yt-formatted-string')?.textContent?.trim() ||
      document.querySelector('h1 yt-formatted-string')?.textContent?.trim() ||
      document.title.replace(' - YouTube', '').trim();

    const url = window.location.href;

    // コラボ動画: ytAttributedStringLink に「A、B」形式でまとめて入っている
    const collab = document.querySelector('#owner a.ytAttributedStringLink')?.textContent?.trim();
    // 通常動画: ytd-channel-name 内の a タグ
    const normal = [
      ...document.querySelectorAll('#owner ytd-channel-name a'),
      ...document.querySelectorAll('ytd-video-owner-renderer ytd-channel-name a'),
    ].map(el => el.textContent?.trim()).filter(Boolean);

    const channel =
      collab ||
      [...new Set(normal)].join(' / ') ||
      document.querySelector('ytd-channel-name a')?.textContent?.trim() ||
      document.querySelector('#channel-name yt-formatted-string')?.textContent?.trim() ||
      '';

    const channelDebug = [...document.querySelectorAll('#owner a')]
      .map(a => `"${a.textContent?.trim()}" [${a.className}]`)
      .filter(s => !s.startsWith('""'))
      .join(' | ');

    // ytInitialData から概要欄全文を取得（最も確実）
    let description = '';
    let matchedSelector = 'ytInitialData';
    try {
      const data = window.ytInitialData;
      const contents =
        data?.contents?.twoColumnWatchNextResults?.results?.results?.contents ?? [];
      const secondaryInfo = contents.find(c => c.videoSecondaryInfoRenderer)
        ?.videoSecondaryInfoRenderer;

      // runs 形式（各テキスト断片を結合）
      const runs = secondaryInfo?.description?.runs;
      if (runs?.length) {
        description = runs.map(r => r.text ?? '').join('');
      }

      // attributedDescription 形式（新しいYouTube）
      if (!description) {
        description = secondaryInfo?.attributedDescription?.content ?? '';
      }
    } catch {}

    // ytInitialData で取れなければ DOM にフォールバック
    if (!description) {
      matchedSelector = 'DOM fallback';
      const expandBtn = document.querySelector(
        '#description-inline-expander #expand, ' +
        '#description-inline-expander tp-yt-paper-button#expand, ' +
        'ytd-text-inline-expander #expand'
      );
      if (expandBtn) {
        expandBtn.click();
        await new Promise(r => setTimeout(r, 400));
      }

      const descSelectors = [
        '#description-inline-expander yt-attributed-string',
        'ytd-text-inline-expander yt-attributed-string',
        '#description yt-attributed-string',
        '#description yt-formatted-string',
        '#description-inline-expander',
        '#description',
      ];

      for (const sel of descSelectors) {
        const el = document.querySelector(sel);
        const text = el?.innerText?.trim() || el?.textContent?.trim() || '';
        if (text && !text.endsWith('もっと見る')) {
          description = text.replace(/\n?表示を少なくする$/, '').trim();
          matchedSelector = `DOM: ${sel}`;
          break;
        }
      }
    }

    // 投稿日時（ytInitialPlayerResponse → ytInitialData の順で探す）
    let publishDate = '';
    try {
      const pf = window.ytInitialPlayerResponse?.microformat?.playerMicroformatRenderer
               ?? window.ytInitialData?.microformat?.playerMicroformatRenderer;
      const raw = pf?.publishDate ?? pf?.uploadDate ?? '';
      publishDate = raw ? raw.slice(0, 10) : ''; // YYYY-MM-DD だけ取る
    } catch {}

    sendResponse({ title, url, channel, description, matchedSelector, channelDebug, publishDate });
  })();

  return true;
});
