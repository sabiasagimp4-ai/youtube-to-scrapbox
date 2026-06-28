const DEFAULTS = {
  vault: '',
  savePath: 'Notes/YouTube',
  outputTarget: 'obsidian',
  scrapboxProject: 'karureference',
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

function isTwitterStatusUrl(url) {
  return /^https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/[^/]+\/status\/\d+/.test(url || '');
}

// ---- UI ----

function setStatus(msg, type = 'info') {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.className = type;
}

function appendLog(msg) {
  const el = document.getElementById('log');
  el.textContent += msg + '\n';
  el.style.display = 'block';
}

function clearLog() {
  const el = document.getElementById('log');
  el.textContent = '';
  el.style.display = 'none';
}

function setProgress(step) {
  const wrap = document.getElementById('progress-wrap');
  const fill = document.getElementById('progress-bar-fill');
  const pct = [0, 20, 60, 90, 100][step] ?? 0;
  wrap.style.display = step > 0 ? 'block' : 'none';
  fill.style.width = `${pct}%`;
  for (let i = 1; i <= 3; i++) {
    const el = document.getElementById(`step-${i}`);
    el.className = 'step' + (i < step ? ' done' : i === step ? ' active' : '');
  }
}

// ---- LM Studio 接続確認 ----

async function checkConnection(cfg) {
  const ind = document.getElementById('lm-indicator');
  ind.className = 'pending';

  if (cfg.provider === 'openrouter') {
    if (!cfg.openrouterKey) {
      ind.textContent = '⚠ OpenRouter: APIキー未設定（⚙設定から入力）';
      ind.className = 'error';
      return;
    }
    ind.textContent = `✓ OpenRouter: ${cfg.openrouterModel}`;
    ind.className = 'ok';
    return;
  }

  if (cfg.provider === 'gemini') {
    if (!cfg.geminiKey) {
      ind.textContent = '⚠ Gemini: APIキー未設定（⚙設定から入力）';
      ind.className = 'error';
      return;
    }
    ind.textContent = `✓ Gemini: ${cfg.geminiModel}`;
    ind.className = 'ok';
    return;
  }

  // Local (LM Studio)
  ind.textContent = '⏳ LM Studio 接続確認中...';
  try {
    const res = await fetch(`${cfg.lmBase}/api/v1/models`);
    if (res.ok) {
      const json = await res.json();
      const list = Array.isArray(json) ? json : (json?.data ?? []);
      const names = list.map(m => m.id ?? m.name ?? JSON.stringify(m)).join(', ') || '(モデル名不明)';
      ind.textContent = `✓ LM Studio: [${names}]`;
      ind.className = 'ok';
    } else {
      ind.textContent = `✗ LM Studio エラー: HTTP ${res.status}`;
      ind.className = 'error';
    }
  } catch (e) {
    ind.textContent = `✗ LM Studio 接続失敗: ${e.message}`;
    ind.className = 'error';
  }
}

// ---- バックグラウンドからの進捗通知を反映(開いている間だけ) ----

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'LOG') appendLog(message.msg);
  else if (message?.type === 'STATUS') setStatus(message.msg, message.statusType);
  else if (message?.type === 'PROGRESS') setProgress(message.step);
});

// ---- メイン ----

async function init() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  checkConnection(s);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  document.getElementById('saveBtn').textContent =
    isTwitterStatusUrl(tab?.url) || s.outputTarget === 'scrapbox'
      ? 'Scrapboxに保存'
      : 'Obsidianに保存';

  document.getElementById('settingsLink').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  document.getElementById('saveBtn').addEventListener('click', async () => {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    clearLog();
    setProgress(1);
    setStatus('保存処理を開始しました(ポップアップを閉じても続行します)', 'info');
    // 実際の保存処理はバックグラウンドで行う。ポップアップを閉じても処理が止まらず、
    // 完了/失敗はchrome.notificationsで通知される。
    chrome.runtime.sendMessage({ type: 'SAVE_REQUEST', tabId: activeTab.id, tabUrl: activeTab.url });
  });
}

init();
