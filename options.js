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

const TAB_PROVIDER_MAP = {
  'tab-local': 'local',
  'tab-openrouter': 'openrouter',
  'tab-gemini': 'gemini'
};

// タブ切り替え
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.provider-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(tab.dataset.target).classList.add('active');
    document.getElementById('provider').value = TAB_PROVIDER_MAP[tab.id] ?? 'local';
  });
});

async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  document.getElementById('vault').value = s.vault;
  document.getElementById('savePath').value = s.savePath;
  document.getElementById('scrapboxProject').value = s.scrapboxProject;
  document.getElementById('scrapboxNameMappingPage').value = s.scrapboxNameMappingPage;
  document.getElementById('gyazoAccessToken').value = s.gyazoAccessToken;
  document.getElementById('discordWebhookUrl').value = s.discordWebhookUrl;
  const targetInput = document.querySelector(`input[name="outputTarget"][value="${s.outputTarget}"]`);
  if (targetInput) targetInput.checked = true;
  document.getElementById('lmBase').value = s.lmBase;
  document.getElementById('model').value = s.model;
  document.getElementById('openrouterKey').value = s.openrouterKey;
  document.getElementById('openrouterModel').value = s.openrouterModel;
  document.getElementById('geminiKey').value = s.geminiKey;
  document.getElementById('geminiModel').value = s.geminiModel;
  document.getElementById('obsidianApiKey').value = s.obsidianApiKey;
  document.getElementById('obsidianApiPort').value = s.obsidianApiPort;

  // 保存済みのプロバイダーでタブを切り替える
  if (s.provider === 'openrouter') {
    document.getElementById('tab-openrouter').click();
  } else if (s.provider === 'gemini') {
    document.getElementById('tab-gemini').click();
  }
}

document.getElementById('saveBtn').addEventListener('click', async () => {
  const settings = {
    vault:            document.getElementById('vault').value.trim(),
    savePath:         document.getElementById('savePath').value.trim().replace(/\/$/, ''),
    outputTarget:     document.querySelector('input[name="outputTarget"]:checked')?.value || 'obsidian',
    scrapboxProject:  document.getElementById('scrapboxProject').value.trim(),
    scrapboxNameMappingPage: document.getElementById('scrapboxNameMappingPage').value.trim(),
    gyazoAccessToken: document.getElementById('gyazoAccessToken').value.trim(),
    discordWebhookUrl: document.getElementById('discordWebhookUrl').value.trim(),
    provider:         document.getElementById('provider').value,
    lmBase:          document.getElementById('lmBase').value.trim().replace(/\/$/, ''),
    model:           document.getElementById('model').value.trim(),
    openrouterKey:   document.getElementById('openrouterKey').value.trim(),
    openrouterModel: document.getElementById('openrouterModel').value.trim(),
    geminiKey:       document.getElementById('geminiKey').value.trim(),
    geminiModel:     document.getElementById('geminiModel').value.trim(),
    obsidianApiKey:  document.getElementById('obsidianApiKey').value.trim(),
    obsidianApiPort: Number(document.getElementById('obsidianApiPort').value) || 27124
  };
  await chrome.storage.sync.set(settings);
  const msg = document.getElementById('saved');
  msg.style.display = 'inline';
  setTimeout(() => { msg.style.display = 'none'; }, 2000);
});

load();
