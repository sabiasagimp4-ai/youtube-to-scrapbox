// 保存処理本体。ポップアップを閉じてもバックグラウンドで継続させるため、
// 重い処理（LLM呼び出し・画像アップロード・ファイル保存）はすべてここで行う。
// popup.js は開始の指示を送るだけで、結果は chrome.notifications で通知する。

const DEFAULTS = {
  vault: '',
  savePath: 'Notes/YouTube',
  outputTarget: 'obsidian',
  scrapboxProject: 'karureference',
  scrapboxNameMappingPage: '名前マッピング',
  discordWebhookUrl: '',
  gyazoAccessToken: '',
  provider: 'local',
  lmBase: 'http://127.0.0.1:1234',
  model: 'qwen/qwen3.5-9b',
  openrouterKey: '',
  openrouterModel: 'google/gemma-3-4b-it:free',
  geminiKey: '',
  geminiModel: 'gemini-2.0-flash',
  obsidianApiKey: '',
  obsidianApiPort: 27124
};

const SYSTEM_PROMPT =
  'あなたはYouTubeのMV概要欄から映像制作クレジットを抽出する専門家です。\n' +
  '\n' +
  'ルール:\n' +
  '1. 概要欄に実際に書かれているクレジットだけを出力する。書かれていない項目は一切出力しない。\n' +
  '2. 映像・ビジュアル制作の役職のみ対象（Direction, Animation, Illustration, 3DCG, VFX, Movie, Design, Jacket, Visualizer, Lyric Motion, Post Effect, Camera, Edit など）。\n' +
  '3. 音楽制作の役職は除外（Music, Lyric, Compose, Arrange, Vocal, Guitar, Recording, Sound, Mastering, Mix Engineer など）。\n' +
  '4. 役職名は概要欄に書かれた表記をそのまま使う。\n' +
  '5. @usernameやURLは出力しない。\n' +
  '6. 映像クレジットが一つも見つからない場合のみ「なし」と答える。\n' +
  '\n' +
  '出力例（概要欄にDirectionとIllustrationしかなければこの2行だけ出す）:\n' +
  'Direction: 山田太郎\n' +
  'Illustration: 鈴木花子';

// ---- ポップアップへの通知(開いていれば反映、閉じていれば無視) ----

function notifyPopup(message) {
  chrome.runtime.sendMessage(message).catch(() => {});
}

function log(msg) {
  console.log(msg);
  notifyPopup({ type: 'LOG', msg });
}

function status(msg, type = 'info') {
  notifyPopup({ type: 'STATUS', msg, statusType: type });
}

function progress(step) {
  notifyPopup({ type: 'PROGRESS', step });
}

function notify(title, message, isError = false) {
  chrome.notifications.create(`save-${Date.now()}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icon128.png'),
    title: isError ? `✗ ${title}` : `✓ ${title}`,
    message: message || ''
  });
}

function confirmActionNotification(title, message, confirmLabel) {
  return new Promise((resolve) => {
    const notifId = `confirm-${Date.now()}`;

    function cleanup() {
      chrome.notifications.onButtonClicked.removeListener(onButtonClicked);
      chrome.notifications.onClosed.removeListener(onClosed);
      chrome.notifications.clear(notifId);
    }
    function onButtonClicked(id, btnIdx) {
      if (id !== notifId) return;
      cleanup();
      resolve(btnIdx === 0);
    }
    function onClosed(id) {
      if (id !== notifId) return;
      cleanup();
      resolve(false);
    }

    chrome.notifications.onButtonClicked.addListener(onButtonClicked);
    chrome.notifications.onClosed.addListener(onClosed);
    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icon128.png'),
      title,
      message,
      buttons: [{ title: confirmLabel }, { title: 'キャンセル' }],
      requireInteraction: true
    });
  });
}

function confirmOverwriteNotification(filename) {
  return confirmActionNotification(
    '上書き確認',
    `「${filename}.md」は既に存在します。上書きしますか？`,
    '上書きする'
  );
}

function confirmScrapboxDuplicateNotification(title) {
  return confirmActionNotification(
    '重複確認',
    `Scrapboxに「${title}」は既に存在します。続行すると内容が重複する可能性があります。続行しますか？`,
    '続行する'
  );
}

// ---- ユーティリティ ----

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fetchVaultFilenames(cfg) {
  if (!cfg.obsidianApiKey) {
    log('[Vault] APIキー未設定 → Wikiリンクスキップ');
    return [];
  }
  const base = `http://127.0.0.1:${cfg.obsidianApiPort}`;

  async function listDir(path) {
    const res = await fetch(`${base}/vault/${path}`, {
      headers: { 'Authorization': `Bearer ${cfg.obsidianApiKey}` }
    });
    if (!res.ok) return [];
    const data = await res.json();
    const items = Array.isArray(data) ? data : (data.files || []);
    const files = [];
    for (const item of items) {
      if (item.endsWith('/')) {
        const sub = await listDir(path + item);
        files.push(...sub);
      } else if (item.endsWith('.md')) {
        files.push(item);
      }
    }
    return files;
  }

  try {
    const allFiles = await listDir('');
    return allFiles
      .map(f => f.split('/').pop().slice(0, -3))
      .filter(n => n.length >= 2 && !n.startsWith('.'));
  } catch (e) {
    log(`[Vault] 接続失敗: ${e.message} — Local REST APIプラグインが起動しているか確認`);
    return [];
  }
}

function linkify(text, sortedNames, wrap) {
  let result = text;
  for (const name of sortedNames) {
    // 大文字小文字を区別せず一致させる(置換先はnameの正しい表記のwrap結果を使うので表記は保たれる)。
    result = result.replace(
      new RegExp(`(?<!\\[)${escapeRegex(name)}(?!\\])`, 'gi'),
      wrap(name)
    );
  }
  return result;
}

function applyWikiLinks(credits, filenames) {
  if (!filenames || filenames.length === 0) return credits;
  const names = [...filenames].sort((a, b) => b.length - a.length);

  return credits.split('\n').map(line => {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) return line;
    const role = line.slice(0, colonIdx + 1);
    const namePart = linkify(line.slice(colonIdx + 1), names, n => `[[${n}]]`);
    return role + namePart;
  }).join('\n');
}

function linkifyChannel(channel, filenames) {
  if (!filenames || filenames.length === 0) return channel;
  const names = [...filenames].sort((a, b) => b.length - a.length);
  return linkify(channel, names, n => `[[${n}]]`);
}

// linkTargetsは「マッチさせたい表記」→「実際にリンクするScrapboxページ名」のMap。
// 表記ゆれ吸収のため、ページ名そのものに加えて名前マッピングページの別名も含む。
function applyScrapboxLinks(credits, linkTargets) {
  if (!linkTargets || linkTargets.size === 0) return credits;
  const names = [...linkTargets.keys()].sort((a, b) => b.length - a.length);

  return credits.split('\n').map(line => {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) return line;
    const role = line.slice(0, colonIdx + 1);
    const namePart = linkify(line.slice(colonIdx + 1), names, n => `[${linkTargets.get(n)}]`);
    return role + namePart;
  }).join('\n');
}

const LATIN_NAME_RE = /^[A-Za-z'-]+(?:\s+[A-Za-z'-]+)+$/;
const NAME_OVERLAP_THRESHOLD = 0.9;

function charSignature(name) {
  return name.toLowerCase().replace(/[^a-z]/g, '').split('').sort().join('');
}

// 2つの文字列がどれだけ同じ文字構成を持つか(Dice係数)。語順違い(同じ文字の並び替え)は1.0になる。
function charOverlapRatio(a, b) {
  const sigA = charSignature(a);
  const sigB = charSignature(b);
  if (!sigA || !sigB) return 0;
  const counts = {};
  for (const c of sigA) counts[c] = (counts[c] || 0) + 1;
  let common = 0;
  for (const c of sigB) {
    if (counts[c] > 0) { common++; counts[c]--; }
  }
  return (2 * common) / (sigA.length + sigB.length);
}

function buildScrapboxLinkTargets(titles, nameMap) {
  const targets = new Map();
  for (const title of titles) targets.set(title, title);
  for (const [alias, canonical] of nameMap.entries()) targets.set(alias, canonical);

  // ローマ字の人名らしき表記(英字2語以上)同士で構成文字の一致率が高ければ、
  // 語順違いや表記ゆれとみなして同一人物として扱う。手動定義(nameMapのキー)は上書きしない。
  const latinKeys = [...targets.keys()].filter(k => LATIN_NAME_RE.test(k));
  for (let i = 0; i < latinKeys.length; i++) {
    for (let j = i + 1; j < latinKeys.length; j++) {
      const a = latinKeys[i];
      const b = latinKeys[j];
      if (targets.get(a) === targets.get(b)) continue;
      if (charOverlapRatio(a, b) < NAME_OVERLAP_THRESHOLD) continue;
      if (!nameMap.has(b)) targets.set(b, targets.get(a));
      else if (!nameMap.has(a)) targets.set(a, targets.get(b));
    }
  }

  return targets;
}

function sanitizeFilename(name) {
  return name.replace(/[*"\\/<>:|?]/g, '').trim().slice(0, 100);
}

function stripThinking(text) {
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

function cleanYoutubeUrl(url) {
  try {
    const u = new URL(url);
    const videoId = u.searchParams.get('v');
    return videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;
  } catch {
    return url;
  }
}

// ---- LLM 呼び出し ----

async function fetchCredits(description, cfg) {
  if (!description) {
    log('[LLM] 概要欄が空のためスキップ');
    return 'なし';
  }
  if (cfg.provider === 'gemini') return fetchCreditsGemini(description, cfg);

  try {
    return await fetchCreditsOpenAI(description, cfg);
  } catch (err) {
    if (cfg.provider === 'openrouter') {
      log(`[LLM] OpenRouterエラー: ${err.message}`);
      log('[LLM] LM Studioにフォールバック...');
      return fetchCreditsOpenAI(description, { ...cfg, provider: 'local' });
    }
    throw err;
  }
}

async function fetchCreditsGemini(description, cfg) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.geminiModel}:generateContent?key=${cfg.geminiKey}`;
  log(`[LLM] プロバイダー: Gemini`);
  log(`[LLM] エンドポイント: ${endpoint.replace(cfg.geminiKey, '***')}`);
  log(`[LLM] モデル: ${cfg.geminiModel}`);
  const len = description.length;
  log(`[LLM] 概要欄 全${len}字送信\n先頭: ${description.slice(0, 120)}\n末尾: ${len > 120 ? '…' + description.slice(-80) : ''}`);

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: description }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 2048 }
      })
    });
  } catch (networkErr) {
    log(`[LLM] ネットワークエラー: ${networkErr.message}`);
    throw new Error(`Gemini に接続できません: ${networkErr.message}`);
  }

  const bodyText = await res.text();
  log(`[LLM] HTTP ステータス: ${res.status}`);
  log(`[LLM] レスポンス (先頭500字):\n${bodyText.slice(0, 500)}`);

  if (!res.ok) throw new Error(`Gemini エラー ${res.status}: ${bodyText.slice(0, 200)}`);

  let data;
  try { data = JSON.parse(bodyText); } catch { throw new Error(`JSONパース失敗: ${bodyText.slice(0, 200)}`); }

  const finishReason = data.candidates?.[0]?.finishReason;
  log(`[LLM] finishReason: ${finishReason}`);

  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!raw) {
    log(`[LLM] content が空: ${JSON.stringify(data.candidates).slice(0, 300)}`);
    return 'なし';
  }
  const result = raw.trim() || 'なし';
  log(`[LLM] 抽出完了: ${result}`);
  return result;
}

async function fetchCreditsOpenAI(description, cfg) {
  const isOpenRouter = cfg.provider === 'openrouter';
  const endpoint = isOpenRouter
    ? 'https://openrouter.ai/api/v1/chat/completions'
    : `${cfg.lmBase}/v1/chat/completions`;
  const model = isOpenRouter ? cfg.openrouterModel : cfg.model;
  const providerLabel = isOpenRouter ? 'OpenRouter' : 'LM Studio';

  log(`[LLM] プロバイダー: ${providerLabel}`);
  log(`[LLM] エンドポイント: ${endpoint}`);
  log(`[LLM] モデル: ${model}`);
  const len = description.length;
  log(`[LLM] 概要欄 全${len}字送信\n先頭: ${description.slice(0, 120)}\n末尾: ${len > 120 ? '…' + description.slice(-80) : ''}`);

  const headers = { 'Content-Type': 'application/json' };
  if (isOpenRouter) {
    headers['Authorization'] = `Bearer ${cfg.openrouterKey}`;
    headers['X-Title'] = 'YouTube to Obsidian';
  }

  // Qwen3系のみ /no_think を付ける
  const userContent = isOpenRouter ? description : `/no_think\n${description}`;

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userContent }
        ],
        temperature: 0.1,
        max_tokens: 2048,
        stream: false
      })
    });
  } catch (networkErr) {
    log(`[LLM] ネットワークエラー: ${networkErr.message}`);
    throw new Error(`AI に接続できません: ${networkErr.message}`);
  }

  const bodyText = await res.text();
  log(`[LLM] HTTP ステータス: ${res.status}`);
  log(`[LLM] レスポンス (先頭500字):\n${bodyText.slice(0, 500)}`);

  if (!res.ok) throw new Error(`${providerLabel} エラー ${res.status}: ${bodyText.slice(0, 200)}`);

  let data;
  try { data = JSON.parse(bodyText); } catch { throw new Error(`JSONパース失敗: ${bodyText.slice(0, 200)}`); }

  const finishReason = data.choices?.[0]?.finish_reason;
  log(`[LLM] finish_reason: ${finishReason}`);
  if (finishReason === 'length') log('[LLM] トークン上限に達した（max_tokens を増やす必要がある）');

  const raw = data.choices?.[0]?.message?.content || '';
  if (!raw) {
    log(`[LLM] content が空: choices = ${JSON.stringify(data.choices).slice(0, 300)}`);
    return 'なし';
  }
  const result = stripThinking(raw) || 'なし';
  log(`[LLM] 抽出完了: ${result}`);
  return result;
}

// ---- Scrapbox ----

const SOCIAL_THUMBNAIL_URL_RE = /https?:\/\/(?:www\.)?(?:twitter\.com|x\.com|instagram\.com)\/[^\s)\]」』、。]+/g;

function buildSocialThumbnailUrl(targetUrl) {
  return `https://s.wordpress.com/mshots/v1/${encodeURIComponent(targetUrl)}?&.png`;
}

function embedSocialThumbnails(text) {
  return text.replace(SOCIAL_THUMBNAIL_URL_RE, (matchedUrl) => {
    const shotUrl = buildSocialThumbnailUrl(matchedUrl);
    return `[${shotUrl}]\n${matchedUrl}`;
  });
}

function buildScrapboxBody(url, credits) {
  return `[${url}]\n${embedSocialThumbnails(credits)}`;
}

function isTwitterStatusUrl(url) {
  return /^https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/[^/]+\/status\/\d+/.test(url || '');
}

function isYoutubeWatchUrl(url) {
  return !!url && url.includes('youtube.com/watch');
}

function isNiconicoWatchUrl(url) {
  return !!url && /^https?:\/\/(?:www\.)?nicovideo\.jp\/watch\//.test(url);
}

function isVimeoUrl(url) {
  return !!url && /^https?:\/\/(?:www\.)?vimeo\.com\/\d+/.test(url);
}

function isInstagramReelUrl(url) {
  return !!url && /^https?:\/\/(?:www\.)?instagram\.com\/(?:reel|reels|p)\/[^/]+/.test(url);
}

function buildInstagramFilename(channel, caption) {
  const summary = (caption || '').replace(/\s+/g, ' ').trim().slice(0, 50);
  if (channel && summary) return sanitizeFilename(`${channel}-${summary}`);
  if (channel) return sanitizeFilename(`Instagram_${channel}`);
  return sanitizeFilename(`Instagram_${Date.now()}`);
}

function buildTwitterScrapboxTitle(url, tweetText) {
  const match = url.match(/^https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/);
  if (match && tweetText) {
    const summary = tweetText.replace(/\s+/g, ' ').trim().slice(0, 50);
    return sanitizeFilename(`${match[1]}-${summary}`);
  }
  return sanitizeFilename(match ? `Twitter_${match[1]}_${match[2]}` : `Twitter_${url}`);
}

function extractTweetText() {
  const article = document.querySelector('article[data-testid="tweet"]');
  const textEl = article?.querySelector('[data-testid="tweetText"]');
  return textEl?.innerText?.trim() || null;
}

async function fetchTweetText(tabId) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: extractTweetText
  });
  return injection?.result || null;
}

function extractTweetAuthor() {
  const article = document.querySelector('article[data-testid="tweet"]');
  const userNameBlock = article?.querySelector('[data-testid="User-Name"]');
  if (!userNameBlock) return null;
  const handleSpan = [...userNameBlock.querySelectorAll('span')].find(s => s.textContent.trim().startsWith('@'));
  return handleSpan?.textContent?.trim() || null;
}

async function fetchTweetAuthor(tabId) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: extractTweetAuthor
  });
  return injection?.result || null;
}

function captureTweetMedia() {
  // フォーカス中のツイート(article)内に限定して検索する。
  // ページ全体から検索すると、タイムライン上の別ツイートの動画を誤って拾ってしまう。
  const article = document.querySelector('article[data-testid="tweet"]');
  if (!article) return null;

  const video = article.querySelector('video');
  if (video) {
    // GIFはTwitter側でtweet_video配下の単一mp4(HLSではない)として配信される。
    // 実動画(ext_tw_video/amplify_video)と違い直接fetchできるURLなので、
    // 静止フレームではなく実体のmp4 URLをそのまま使う。
    const src = video.currentSrc || video.querySelector('source')?.src || '';
    if (/video\.twimg\.com\/tweet_video\//.test(src)) {
      return { type: 'gif', url: src };
    }

    if (video.videoWidth) {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      return { type: 'video', dataUrl: canvas.toDataURL('image/png') };
    }
  }

  const img = article.querySelector('[data-testid="tweetPhoto"] img');
  if (img?.src) {
    return { type: 'photo', url: img.src.replace(/name=\w+/, 'name=orig') };
  }

  return null;
}

async function captureTwitterMedia(tabId) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: captureTweetMedia
  });
  return injection?.result || null;
}

async function uploadBlobToGyazo(blob, filename, accessToken) {
  const form = new FormData();
  form.append('access_token', accessToken);
  form.append('imagedata', blob, filename);
  const res = await fetch('https://upload.gyazo.com/api/upload', { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Gyazoアップロード失敗 (${res.status})`);
  const json = await res.json();
  return json.url || null;
}

async function uploadToGyazo(dataUrl, accessToken) {
  const blob = await (await fetch(dataUrl)).blob();
  return uploadBlobToGyazo(blob, 'capture.png', accessToken);
}

async function uploadImageUrlToGyazo(imageUrl, accessToken) {
  const res = await fetch(imageUrl);
  if (!res.ok) throw new Error(`画像取得失敗 (${res.status})`);
  const blob = await res.blob();
  return uploadBlobToGyazo(blob, 'photo.jpg', accessToken);
}

async function resolveThumbnailForEmbed(thumbnailUrl, gyazoAccessToken) {
  if (!thumbnailUrl) return '';
  if (gyazoAccessToken) {
    try {
      const gyazoUrl = await uploadImageUrlToGyazo(thumbnailUrl, gyazoAccessToken);
      if (gyazoUrl) return gyazoUrl;
    } catch (err) {
      log(`[Gyazo] サムネイルアップロード失敗: ${err.message}`);
    }
  }
  return thumbnailUrl;
}

async function buildTwitterThumbnailBody(tab, gyazoAccessToken) {
  try {
    const media = await captureTwitterMedia(tab.id);

    if (media?.type === 'photo') {
      if (gyazoAccessToken) {
        const imageUrl = await uploadImageUrlToGyazo(media.url, gyazoAccessToken);
        if (imageUrl) return `[${imageUrl}]\n${tab.url}`;
      }
      // Gyazo未設定/失敗時はフラグメント(#.png)でtwimg画像を直接埋め込む。
      // クエリ(?&.png)だとtwimg側が未知パラメータとして404を返すため使えない。
      return `[${media.url}#.png]\n${tab.url}`;
    }

    if (media?.type === 'gif') {
      // GyazoはGIFアニメーション(mp4)をそのまま受け付けないため、Gyazo経由にせず
      // 写真と同じ#拡張子フラグメント方式でtwimgのmp4を直接埋め込む(Scrapboxが動画として再生表示する)。
      return `[${media.url}#.mp4]\n${tab.url}`;
    }

    if (media?.type === 'video' && gyazoAccessToken) {
      const imageUrl = await uploadToGyazo(media.dataUrl, gyazoAccessToken);
      if (imageUrl) return `[${imageUrl}]\n${tab.url}`;
    }
  } catch (err) {
    log(`[サムネイル] 取得失敗、スクリーンショット方式にフォールバック: ${err.message}`);
  }
  return embedSocialThumbnails(tab.url);
}

function buildScrapboxUrl(project, title, body) {
  return `https://scrapbox.io/${project}/${encodeURIComponent(title)}?body=${encodeURIComponent(body)}`;
}

function buildScrapboxPageUrl(project, title) {
  return `https://scrapbox.io/${project}/${encodeURIComponent(title)}`;
}

async function notifyDiscord(webhookUrl, content) {
  if (!webhookUrl) return;
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content })
    });
    if (!res.ok) log(`[Discord] 通知送信失敗 (${res.status})`);
  } catch (e) {
    log(`[Discord] 通知送信失敗: ${e.message}`);
  }
}

async function openScrapbox(project, title, body) {
  const url = buildScrapboxUrl(project, title, body);
  const existingTabs = await chrome.tabs.query({ url: `https://scrapbox.io/${project}/*` });
  if (existingTabs.length > 0) {
    await chrome.tabs.update(existingTabs[0].id, { url });
  } else {
    await chrome.tabs.create({ url, active: false });
  }
}

async function scrapboxPageExists(project, title) {
  try {
    const res = await fetch(
      `https://scrapbox.io/api/pages/${encodeURIComponent(project)}/${encodeURIComponent(title)}`,
      { credentials: 'include' }
    );
    if (!res.ok) return false;
    // 未作成のページでもリンクプレビュー用に200が返るため、res.okだけでは判定できない。
    // 実在するページのみ persistent: true が付く。
    const data = await res.json();
    return data?.persistent === true;
  } catch {
    return false;
  }
}

// 既に同名ページが存在する場合、bodyパラメータで開くと内容が重複しうるため事前に確認する。
async function saveToScrapboxChecked(cfg, title, body) {
  const exists = await scrapboxPageExists(cfg.scrapboxProject, title);
  if (exists) {
    log(`[Scrapbox] 重複ページを検出: ${title}`);
    const proceed = await confirmScrapboxDuplicateNotification(title);
    if (!proceed) {
      progress(0);
      status('キャンセルしました', 'info');
      return;
    }
  }
  await openScrapbox(cfg.scrapboxProject, title, body);
  progress(4);
  status(`✓ Scrapboxに保存しました\nページ名: ${title}`, 'ok');
  notify('Scrapboxに保存しました', title);
  const pageUrl = buildScrapboxPageUrl(cfg.scrapboxProject, title);
  await notifyDiscord(cfg.discordWebhookUrl, `📝 Scrapboxページを保存しました: **${title}**\n${pageUrl}`);
}

// ---- Obsidian ----

function buildNote(url, channel, credits, publishDate) {
  return [
    '#リファレンス',
    '',
    `![](${url})`,
    '',
    '---',
    `URL : ${url}`,
    `投稿日 : ${publishDate || ''}`,
    `動画クレジット : ${credits}`,
    `投稿者 : ${channel}`,
    'ジャンル : ',
    '感想 : '
  ].join('\n');
}

function buildThumbnailNote(url, channel, publishDate, thumbnailUrl) {
  return [
    '#リファレンス',
    '',
    `![](${thumbnailUrl || url})`,
    '',
    '---',
    `URL : ${url}`,
    `投稿日 : ${publishDate || ''}`,
    `movie : ${channel}`,
    'ジャンル : ',
    '感想 : '
  ].join('\n');
}

const CACHE_TTL = 5 * 60 * 1000; // 5分

async function fetchScrapboxPageTitles(project) {
  const titles = [];
  const limit = 1000;
  let skip = 0;
  try {
    while (true) {
      const res = await fetch(
        `https://scrapbox.io/api/pages/${encodeURIComponent(project)}?limit=${limit}&skip=${skip}`,
        { credentials: 'include' }
      );
      if (!res.ok) break;
      const data = await res.json();
      const pages = data.pages || [];
      titles.push(...pages.map(p => p.title));
      skip += pages.length;
      if (pages.length === 0 || skip >= (data.count || 0)) break;
    }
  } catch (e) {
    log(`[Scrapbox] ページ一覧取得失敗: ${e.message}`);
  }
  return titles;
}

async function fetchScrapboxPageTitlesCached(cfg) {
  try {
    const { scrapboxTitlesCache } = await chrome.storage.session.get('scrapboxTitlesCache');
    if (
      scrapboxTitlesCache &&
      scrapboxTitlesCache.project === cfg.scrapboxProject &&
      Date.now() - scrapboxTitlesCache.ts < CACHE_TTL
    ) {
      log(`[Scrapbox] ページ一覧キャッシュ使用 (ページ数: ${scrapboxTitlesCache.titles.length})`);
      return scrapboxTitlesCache.titles;
    }
  } catch {}
  const titles = await fetchScrapboxPageTitles(cfg.scrapboxProject);
  try {
    await chrome.storage.session.set({
      scrapboxTitlesCache: { project: cfg.scrapboxProject, titles, ts: Date.now() }
    });
  } catch {}
  return titles;
}

// 名前マッピングページの本文から「正式名 別名1 別名2...」の行を読み取り、
// 別名→正式名のMapを作る。1行目はページタイトル行なので読み飛ばす。
async function fetchScrapboxNameMap(project, mappingPageTitle) {
  const map = new Map();
  if (!mappingPageTitle) return map;
  try {
    const res = await fetch(
      `https://scrapbox.io/api/pages/${encodeURIComponent(project)}/${encodeURIComponent(mappingPageTitle)}`,
      { credentials: 'include' }
    );
    if (!res.ok) return map;
    const data = await res.json();
    if (!data?.persistent) return map;
    const lines = (data.lines || []).map(l => l.text).slice(1);
    for (const line of lines) {
      // カンマ区切り。各別名内のスペース(例: "Shun Yamaguchi")を保持するため、
      // 空白区切りではなくカンマ区切りにしている。
      const parts = line.split(/[,、]/).map(s => s.trim()).filter(Boolean);
      if (parts.length < 2) continue;
      const [canonical, ...aliases] = parts;
      for (const alias of aliases) map.set(alias, canonical);
    }
  } catch (e) {
    log(`[Scrapbox] 名前マッピング取得失敗: ${e.message}`);
  }
  return map;
}

async function fetchScrapboxNameMapCached(cfg) {
  try {
    const { scrapboxNameMapCache } = await chrome.storage.session.get('scrapboxNameMapCache');
    if (
      scrapboxNameMapCache &&
      scrapboxNameMapCache.project === cfg.scrapboxProject &&
      scrapboxNameMapCache.page === cfg.scrapboxNameMappingPage &&
      Date.now() - scrapboxNameMapCache.ts < CACHE_TTL
    ) {
      log(`[Scrapbox] 名前マッピングキャッシュ使用 (${scrapboxNameMapCache.entries.length}件)`);
      return new Map(scrapboxNameMapCache.entries);
    }
  } catch {}
  const map = await fetchScrapboxNameMap(cfg.scrapboxProject, cfg.scrapboxNameMappingPage);
  try {
    await chrome.storage.session.set({
      scrapboxNameMapCache: {
        project: cfg.scrapboxProject,
        page: cfg.scrapboxNameMappingPage,
        entries: [...map.entries()],
        ts: Date.now()
      }
    });
  } catch {}
  return map;
}

async function fetchVaultFilenamesCached(cfg) {
  try {
    const { vaultCache } = await chrome.storage.session.get('vaultCache');
    if (vaultCache && Date.now() - vaultCache.ts < CACHE_TTL) {
      log(`[Vault] キャッシュ使用 (ノート数: ${vaultCache.names.length})`);
      return vaultCache.names;
    }
  } catch {}
  const names = await fetchVaultFilenames(cfg);
  try {
    await chrome.storage.session.set({ vaultCache: { names, ts: Date.now() } });
  } catch {}
  return names;
}

async function fileExists(cfg, savePath, filename) {
  if (!cfg.obsidianApiKey) return false;
  const filepath = `${savePath}/${filename}.md`;
  try {
    const res = await fetch(
      `http://127.0.0.1:${cfg.obsidianApiPort}/vault/${filepath}`,
      { headers: { 'Authorization': `Bearer ${cfg.obsidianApiKey}` } }
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function openObsidian(vault, savePath, filename, content, mode = 'new') {
  const filepath = `${savePath}/${filename}.md`;
  const uri =
    'obsidian://advanced-uri' +
    `?vault=${encodeURIComponent(vault)}` +
    `&filepath=${encodeURIComponent(filepath)}` +
    `&data=${encodeURIComponent(content)}` +
    `&mode=${mode}`;
  // obsidian:// はカスタムプロトコルのため、タブを開いてOSのハンドラに引き渡したら不要になる。
  const tab = await chrome.tabs.create({ url: uri, active: false });
  setTimeout(() => chrome.tabs.remove(tab.id).catch(() => {}), 1500);
}

// ---- メイン ----

async function performSave(tabId, tabUrl) {
  const cfg = await chrome.storage.sync.get(DEFAULTS);
  progress(1);
  status('保存処理を開始しました(ポップアップを閉じても続行します)', 'info');

  try {
    // Twitter/Xの投稿ページはYouTubeの抽出処理を経由せず、URL+サムネイルのみでScrapboxに保存する。
    if (isTwitterStatusUrl(tabUrl)) {
      const tweetText = await fetchTweetText(tabId);
      const tweetAuthor = await fetchTweetAuthor(tabId);
      log(`[DOM] ツイート本文: ${tweetText ? `全${tweetText.length}字取得` : '(取得失敗)'}`);
      log(`[DOM] 投稿者: ${tweetAuthor || '(取得失敗)'}`);
      const filename = buildTwitterScrapboxTitle(tabUrl, tweetText);
      const mediaBody = await buildTwitterThumbnailBody({ id: tabId, url: tabUrl }, cfg.gyazoAccessToken);
      const body = `${mediaBody}\nmovie : ${tweetAuthor || ''}`;
      await saveToScrapboxChecked(cfg, filename, body);
      return;
    }

    // ニコニコ動画はクレジット抽出を行わず、サムネイル画像のみで保存する。
    if (isNiconicoWatchUrl(tabUrl)) {
      const niconicoData = await chrome.tabs.sendMessage(tabId, { type: 'GET_VIDEO_DATA' });
      if (!niconicoData?.title) {
        progress(0);
        status('動画データを取得できませんでした。ページを再読み込みして試してください。', 'error');
        notify('保存できませんでした', '動画データを取得できませんでした', true);
        return;
      }
      log(`[DOM] タイトル: ${niconicoData.title}`);
      log(`[DOM] 投稿者: ${niconicoData.channel || '(空)'}`);
      log(`[DOM] サムネイル: ${niconicoData.thumbnailUrl || '(取得失敗)'}`);

      progress(3);
      const niconicoFilename = sanitizeFilename(niconicoData.title);
      const embedThumbnailUrl = await resolveThumbnailForEmbed(niconicoData.thumbnailUrl, cfg.gyazoAccessToken);

      if (cfg.outputTarget === 'scrapbox') {
        const body = embedThumbnailUrl
          ? `[${embedThumbnailUrl}]\n${niconicoData.url}`
          : `[${niconicoData.url}]`;
        await saveToScrapboxChecked(cfg, niconicoFilename, body);
        return;
      }

      const note = buildThumbnailNote(niconicoData.url, niconicoData.channel, niconicoData.publishDate, embedThumbnailUrl);
      const exists = await fileExists(cfg, cfg.savePath, niconicoFilename);
      let mode = 'new';
      if (exists) {
        const overwrite = await confirmOverwriteNotification(niconicoFilename);
        if (!overwrite) {
          progress(0);
          status('キャンセルしました', 'info');
          return;
        }
        mode = 'overwrite';
      }
      await openObsidian(cfg.vault, cfg.savePath, niconicoFilename, note, mode);
      progress(4);
      status(`✓ 保存しました\nファイル名: ${niconicoFilename}.md`, 'ok');
      notify('Obsidianに保存しました', `${niconicoFilename}.md`);
      return;
    }

    // Vimeoはld+jsonのVideoObjectから取得したデータのみで、サムネイル画像で保存する。
    if (isVimeoUrl(tabUrl)) {
      const vimeoData = await chrome.tabs.sendMessage(tabId, { type: 'GET_VIDEO_DATA' });
      if (!vimeoData?.title) {
        progress(0);
        status('動画データを取得できませんでした。ページを再読み込みして試してください。', 'error');
        notify('保存できませんでした', '動画データを取得できませんでした', true);
        return;
      }
      log(`[DOM] タイトル: ${vimeoData.title}`);
      log(`[DOM] 投稿者: ${vimeoData.channel || '(空)'}`);
      log(`[DOM] サムネイル: ${vimeoData.thumbnailUrl || '(取得失敗)'}`);

      progress(3);
      const vimeoFilename = sanitizeFilename(vimeoData.title);
      const embedThumbnailUrl = await resolveThumbnailForEmbed(vimeoData.thumbnailUrl, cfg.gyazoAccessToken);

      if (cfg.outputTarget === 'scrapbox') {
        const body = embedThumbnailUrl
          ? `[${embedThumbnailUrl}]\n${vimeoData.url}`
          : `[${vimeoData.url}]`;
        await saveToScrapboxChecked(cfg, vimeoFilename, body);
        return;
      }

      const note = buildThumbnailNote(vimeoData.url, vimeoData.channel, vimeoData.publishDate, embedThumbnailUrl);
      const exists = await fileExists(cfg, cfg.savePath, vimeoFilename);
      let mode = 'new';
      if (exists) {
        const overwrite = await confirmOverwriteNotification(vimeoFilename);
        if (!overwrite) {
          progress(0);
          status('キャンセルしました', 'info');
          return;
        }
        mode = 'overwrite';
      }
      await openObsidian(cfg.vault, cfg.savePath, vimeoFilename, note, mode);
      progress(4);
      status(`✓ 保存しました\nファイル名: ${vimeoFilename}.md`, 'ok');
      notify('Obsidianに保存しました', `${vimeoFilename}.md`);
      return;
    }

    // Instagramのリール/投稿はDOM直読みで取得したキャプション・投稿者・カバー画像のみで保存する。
    if (isInstagramReelUrl(tabUrl)) {
      const igData = await chrome.tabs.sendMessage(tabId, { type: 'GET_VIDEO_DATA' });
      if (!igData?.thumbnailUrl && !igData?.title) {
        progress(0);
        status('投稿データを取得できませんでした。ページを再読み込みして試してください。', 'error');
        notify('保存できませんでした', '投稿データを取得できませんでした', true);
        return;
      }
      log(`[DOM] 投稿者: ${igData.channel || '(空)'}`);
      log(`[DOM] キャプション: ${igData.title ? `全${igData.title.length}字取得` : '(空)'}`);
      log(`[DOM] サムネイル: ${igData.thumbnailUrl || '(取得失敗)'}`);

      progress(3);
      const igFilename = buildInstagramFilename(igData.channel, igData.title);
      const embedThumbnailUrl = await resolveThumbnailForEmbed(igData.thumbnailUrl, cfg.gyazoAccessToken);

      if (cfg.outputTarget === 'scrapbox') {
        const body = embedThumbnailUrl
          ? `[${embedThumbnailUrl}]\n${igData.url}`
          : `[${igData.url}]`;
        await saveToScrapboxChecked(cfg, igFilename, body);
        return;
      }

      const note = buildThumbnailNote(igData.url, igData.channel, igData.publishDate, embedThumbnailUrl);
      const exists = await fileExists(cfg, cfg.savePath, igFilename);
      let mode = 'new';
      if (exists) {
        const overwrite = await confirmOverwriteNotification(igFilename);
        if (!overwrite) {
          progress(0);
          status('キャンセルしました', 'info');
          return;
        }
        mode = 'overwrite';
      }
      await openObsidian(cfg.vault, cfg.savePath, igFilename, note, mode);
      progress(4);
      status(`✓ 保存しました\nファイル名: ${igFilename}.md`, 'ok');
      notify('Obsidianに保存しました', `${igFilename}.md`);
      return;
    }

    if (!isYoutubeWatchUrl(tabUrl)) {
      progress(0);
      status('YouTubeの動画ページで使ってください', 'error');
      notify('保存できませんでした', 'YouTubeの動画ページで使ってください', true);
      return;
    }

    const data = await chrome.tabs.sendMessage(tabId, { type: 'GET_VIDEO_DATA' });

    if (!data?.title) {
      progress(0);
      status('動画データを取得できませんでした。ページを再読み込みして試してください。', 'error');
      notify('保存できませんでした', '動画データを取得できませんでした', true);
      return;
    }
    log(`[DOM] タイトル: ${data.title}`);
    log(`[DOM] 投稿者: ${data.channel || '(空)'}`);
    log(`[DOM] URL: ${data.url}`);
    log(`[DOM] 投稿日: ${data.publishDate || '(取得失敗)'}`);
    log(`[DOM] 概要欄セレクタ: ${data.matchedSelector}`);
    log(`[DOM] 概要欄: ${data.description ? `全${data.description.length}字取得` : '(空)'}`);

    progress(2);
    const rawCredits = await fetchCredits(data.description, cfg);

    progress(3);
    const filename = sanitizeFilename(data.title);
    const cleanUrl = cleanYoutubeUrl(data.url);

    // Scrapbox出力はここで完了してreturnする。以降はObsidian専用の処理。
    if (cfg.outputTarget === 'scrapbox') {
      const scrapboxTitles = await fetchScrapboxPageTitlesCached(cfg);
      const nameMap = await fetchScrapboxNameMapCached(cfg);
      log(`[Scrapbox] ページ数: ${scrapboxTitles.length}, 別名マッピング数: ${nameMap.size}`);
      const linkTargets = buildScrapboxLinkTargets(scrapboxTitles, nameMap);
      const linkedCredits = applyScrapboxLinks(rawCredits, linkTargets);
      const body = buildScrapboxBody(cleanUrl, linkedCredits);
      await saveToScrapboxChecked(cfg, filename, body);
      return;
    }

    const vaultFilenames = await fetchVaultFilenamesCached(cfg);
    log(`[Vault] ノート数: ${vaultFilenames.length}`);
    const credits = applyWikiLinks(rawCredits, vaultFilenames);
    const channel = linkifyChannel(data.channel, vaultFilenames);
    const note = buildNote(cleanUrl, channel, credits, data.publishDate);

    const exists = await fileExists(cfg, cfg.savePath, filename);
    let mode = 'new';
    if (exists) {
      const overwrite = await confirmOverwriteNotification(filename);
      if (!overwrite) {
        progress(0);
        status('キャンセルしました', 'info');
        return;
      }
      mode = 'overwrite';
    }

    await openObsidian(cfg.vault, cfg.savePath, filename, note, mode);
    progress(4);
    status(`✓ 保存しました\nファイル名: ${filename}.md`, 'ok');
    notify('Obsidianに保存しました', `${filename}.md`);
  } catch (err) {
    progress(0);
    if (err.message?.includes('Could not establish connection')) {
      status('content.jsと通信できません。ページを再読み込みしてください。', 'error');
      notify('保存に失敗しました', 'ページを再読み込みしてください', true);
    } else {
      status(`エラー: ${err.message}`, 'error');
      notify('保存に失敗しました', err.message, true);
    }
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'SAVE_REQUEST') {
    performSave(message.tabId, message.tabUrl);
  }
});
