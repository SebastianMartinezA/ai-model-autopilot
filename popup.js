'use strict';

const SITE_DEFS = {
  gemini: {
    label: 'Gemini',
    url: 'gemini.google.com',
    defaults: { enabled: true, modelQuery: 'neon', thinking: 'high' },
    supportsThinking: true,
    hint: 'When gemini.google.com opens, looks for "neon", selects it if available, and sets thinking to High. If it is missing or locked, nothing changes.'
  },
  chatgpt: {
    label: 'ChatGPT',
    url: 'chatgpt.com',
    defaults: { enabled: true, modelQuery: 'pro', thinking: 'off' },
    supportsThinking: false,
    hint: 'When chatgpt.com opens, selects the intelligence picker option matching the text (default "pro"). If it is not available on your account, nothing changes.'
  },
  claude: {
    label: 'Claude',
    url: 'claude.ai',
    defaults: { enabled: true, modelQuery: 'opus', thinking: 'high' },
    supportsThinking: true,
    hint: 'When claude.ai opens, selects the matching model (default "opus") and enables "Adaptive thinking" if present. Low turns it off; Leave untouched keeps it as is.'
  },
  deepseek: {
    label: 'DeepSeek',
    url: 'chat.deepseek.com',
    defaults: { enabled: true, modelQuery: 'expert', thinking: 'high' },
    supportsThinking: true,
    hint: 'When chat.deepseek.com opens, selects the mode (default "expert") and enables DeepThink if present. Low turns DeepThink off; Leave untouched does not touch it.'
  },
  zai: {
    label: 'Z.ai (GLM)',
    url: 'chat.z.ai',
    defaults: { enabled: true, modelQuery: 'GLM-5.4', thinking: 'off' },
    supportsThinking: false,
    hint: 'When chat.z.ai opens, selects the GLM model matching the text (default "GLM-5.4"), only if it is available on your account.'
  }
};

const SITE_IDS = Object.keys(SITE_DEFS);

const enabledEl = document.getElementById('enabled');
const siteSelectEl = document.getElementById('siteSelect');
const tabInfoEl = document.getElementById('tabInfo');
const modelQueryEl = document.getElementById('modelQuery');
const thinkingFieldEl = document.getElementById('thinkingField');
const thinkingEl = document.getElementById('thinking');
const applyNowEl = document.getElementById('applyNow');
const resultEl = document.getElementById('result');
const hintEl = document.getElementById('hint');

let siteId = 'gemini';
let sitesStore = {};
let activeTab = null;

function sanitizeSite(def, raw) {
  const r = raw || {};
  const modelQuery = String(r.modelQuery || '').trim().slice(0, 60) || def.defaults.modelQuery;
  const thinking = ['high', 'medium', 'low', 'off'].includes(r.thinking) ? r.thinking : def.defaults.thinking;
  return { enabled: r.enabled !== false, modelQuery, thinking };
}

function siteIdFromTab(tab) {
  try {
    const host = new URL(tab?.url || '').hostname.toLowerCase();
    if (host === 'gemini.google.com') return 'gemini';
    if (host === 'chatgpt.com' || host === 'chat.openai.com' || host.endsWith('.chatgpt.com')) return 'chatgpt';
    if (host === 'claude.ai' || host.endsWith('.claude.ai')) return 'claude';
    if (host === 'chat.deepseek.com' || host === 'deepseek.com') return 'deepseek';
    if (host === 'chat.z.ai' || host === 'z.ai') return 'zai';
  } catch {
    // URL not accessible for this tab
  }
  return null;
}

function showResult(result) {
  if (!result) {
    resultEl.textContent = 'No data yet.';
    resultEl.className = 'result';
    return;
  }
  const time = result.at
    ? new Date(result.at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    : '';
  resultEl.textContent = `${result.message || ''}${time ? ` (${time})` : ''}`;
  resultEl.className = `result ${result.ok ? 'ok' : 'err'}`;
}

function renderFields() {
  const def = SITE_DEFS[siteId];
  const site = sitesStore[siteId];
  enabledEl.checked = site.enabled !== false;
  modelQueryEl.value = site.modelQuery || def.defaults.modelQuery;
  modelQueryEl.placeholder = def.defaults.modelQuery;
  thinkingEl.value = ['high', 'medium', 'low', 'off'].includes(site.thinking)
    ? site.thinking
    : def.defaults.thinking;
  thinkingFieldEl.hidden = !def.supportsThinking;
  hintEl.textContent = def.hint;
}

async function loadResultForSite() {
  const key = `result_${siteId}`;
  try {
    const stored = await chrome.storage.local.get({ [key]: null });
    showResult(stored[key]);
  } catch {
    showResult(null);
  }
}

async function refreshTabInfo() {
  const def = SITE_DEFS[siteId];
  if (!activeTab?.id || siteIdFromTab(activeTab) !== siteId) {
    tabInfoEl.textContent = `Open a ${def.url} tab to apply from here.`;
    return;
  }
  try {
    const state = await chrome.tabs.sendMessage(activeTab.id, { type: 'AI_GET_STATE' });
    if (!state) {
      tabInfoEl.textContent = `Current tab: ${def.label}`;
    } else if (!state.pickerFound) {
      tabInfoEl.textContent = `Current tab: ${def.label} (selector not loaded yet)`;
    } else {
      tabInfoEl.textContent = `Current tab: ${def.label} · selector detected` +
        (state.appliedNow ? ' · already applied' : '');
    }
  } catch {
    tabInfoEl.textContent = `Current tab: ${def.label} (reload the page to activate the extension)`;
  }
}

async function loadSettings() {
  let stored = {};
  try {
    stored = await chrome.storage.local.get({
      sites: null, enabled: undefined, modelQuery: undefined, thinking: undefined
    });
  } catch {
    stored = {};
  }
  for (const id of SITE_IDS) {
    sitesStore[id] = sanitizeSite(SITE_DEFS[id], stored.sites?.[id]);
  }
  if (!stored.sites && (stored.enabled !== undefined || stored.modelQuery !== undefined || stored.thinking !== undefined)) {
    sitesStore.gemini = sanitizeSite(SITE_DEFS.gemini, {
      enabled: stored.enabled, modelQuery: stored.modelQuery, thinking: stored.thinking
    });
  }
  try {
    [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    activeTab = null;
  }
  const tabSite = siteIdFromTab(activeTab);
  siteId = tabSite || 'gemini';
  if (!stored.sites) {
    // Save the new format so the content script and popup agree.
    await chrome.storage.local.set({ sites: sitesStore });
  }
  siteSelectEl.value = siteId;
  renderFields();
  await loadResultForSite();
  await refreshTabInfo();
}

async function saveCurrentSite() {
  const def = SITE_DEFS[siteId];
  const modelQuery = modelQueryEl.value.trim() || def.defaults.modelQuery;
  sitesStore[siteId] = {
    enabled: enabledEl.checked,
    modelQuery,
    thinking: def.supportsThinking ? thinkingEl.value : (sitesStore[siteId]?.thinking || def.defaults.thinking)
  };
  try {
    await chrome.storage.local.set({ sites: sitesStore });
  } catch {
    // without storage there is nothing to save
  }
}

enabledEl.addEventListener('change', saveCurrentSite);
thinkingEl.addEventListener('change', saveCurrentSite);
modelQueryEl.addEventListener('change', () => {
  if (!modelQueryEl.value.trim()) modelQueryEl.value = SITE_DEFS[siteId].defaults.modelQuery;
  saveCurrentSite();
});

siteSelectEl.addEventListener('change', async () => {
  siteId = siteSelectEl.value;
  renderFields();
  await loadResultForSite();
  await refreshTabInfo();
});

applyNowEl.addEventListener('click', async () => {
  applyNowEl.disabled = true;
  const originalText = applyNowEl.textContent;
  applyNowEl.textContent = 'Applying...';
  try {
    await saveCurrentSite();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw Object.assign(new Error('No active tab'), { userFacing: true });
    const tabSite = siteIdFromTab(tab);
    if (!tabSite) throw Object.assign(new Error('Unsupported site'), { userFacing: true });
    if (tabSite !== siteId) {
      throw Object.assign(new Error(`The active tab is ${SITE_DEFS[tabSite].label}, not ${SITE_DEFS[siteId].label}`),
        { userFacing: true });
    }
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'AI_APPLY_NOW' });
    if (!response) {
      showResult({ ok: false, message: 'No response from the page' });
    } else {
      showResult(response);
    }
    await refreshTabInfo();
  } catch (err) {
    showResult({
      ok: false,
      message: err?.userFacing
        ? err.message
        : 'Open a Gemini, ChatGPT, Claude, DeepSeek, or Z.ai tab and try again'
    });
  } finally {
    applyNowEl.disabled = false;
    applyNowEl.textContent = originalText;
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const key = `result_${siteId}`;
  if (changes[key]) showResult(changes[key].newValue);
  if (changes.sites?.newValue) {
    for (const id of SITE_IDS) {
      sitesStore[id] = sanitizeSite(SITE_DEFS[id], changes.sites.newValue[id]);
    }
  }
});

(async () => {
  siteSelectEl.innerHTML = '';
  for (const id of SITE_IDS) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = SITE_DEFS[id].label;
    siteSelectEl.appendChild(opt);
  }
  await loadSettings();
})();
