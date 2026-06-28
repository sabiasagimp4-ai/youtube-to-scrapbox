chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.type !== 'GET_VIDEO_DATA') return;

  (async () => {
    const url = window.location.href;

    // og:タグ・application/ld+jsonはInstagramのリール/投稿ページでは空のため使えない。
    // そのため現在表示中の<video>を起点に、<video>がちょうど1個だけ含まれる
    // 最小の祖先要素までDOMを遡ってスコープを絞り、隣の投稿(プリロードされている)の
    // キャプション・投稿者・画像が混入しないようにする。
    function findContainer() {
      const videos = [...document.querySelectorAll('video')];
      const visible = videos.find(v =>
        v.offsetWidth > 0 && v.offsetHeight > 0 &&
        v.getBoundingClientRect().top < window.innerHeight &&
        v.getBoundingClientRect().bottom > 0
      );
      if (!visible) return null;

      let container = visible.parentElement;
      let lastSingleVideo = container;
      while (container && container.querySelectorAll('video').length <= 1) {
        lastSingleVideo = container;
        container = container.parentElement;
      }
      return lastSingleVideo;
    }

    const container = findContainer();

    let channel = '';
    let title = '';
    let thumbnailUrl = '';

    if (container) {
      const anchors = [...container.querySelectorAll('a')].map(a => ({
        href: a.getAttribute('href') || '',
        text: a.textContent.trim()
      }));
      // 投稿者リンクは /username/ または /username/reels/ の形。テキストが空の方は
      // アイコン用リンクなので、テキストがある方を投稿者名として使う。
      const authorLink = anchors.find(a => /^\/[A-Za-z0-9_.]+\/(reels\/)?$/.test(a.href) && a.text);
      channel = authorLink?.text || '';

      const captions = [...container.querySelectorAll('span[dir="auto"], div[dir="auto"]')]
        .map(el => el.textContent.trim())
        .filter(t => t.length > 5);
      title = [...new Set(captions)][0] || '';

      // 実際の動画はblob: URLでバックグラウンドから取得できないため、
      // カバー画像(直接フェッチ可能なCDN URL)をサムネイルとして使う。最大サイズのものが本編。
      const imgs = [...container.querySelectorAll('img')]
        .map(img => ({ src: img.currentSrc || img.src, area: (img.naturalWidth || 0) * (img.naturalHeight || 0) }))
        .filter(i => i.src)
        .sort((a, b) => b.area - a.area);
      thumbnailUrl = imgs[0]?.src || '';
    }

    if (!title) {
      title = document.title.replace(/\s*[•·]\s*Instagram.*$/, '').trim();
    }

    // リール画面には<time>要素が存在せず、投稿日時はDOMから取得できない。
    const publishDate = '';
    const matchedSelector = container ? 'video-scoped DOM' : 'fallback';

    sendResponse({ title, url, channel, publishDate, thumbnailUrl, matchedSelector });
  })();

  return true;
});
