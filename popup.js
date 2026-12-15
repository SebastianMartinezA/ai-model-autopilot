'use strict';

const SITE_DEFS = {
  gemini: {
    label: 'Gemini',
    url: 'gemini.google.com',
    defaults: { enabled: true, modelQuery: 'neon', thinking: 'high' },
    supportsThinking: true,
    hint: 'Al abrir gemini.google.com busca "neon", lo elige si está disponible y pone pensamiento alto. Si no aparece o está bloqueado, no cambia nada.'
  },
  chatgpt: {
    label: 'ChatGPT',
    url: 'chatgpt.com',
    defaults: { enabled: true, modelQuery: 'pro', thinking: 'off' },
    supportsThinking: false,
    hint: 'Al abrir chatgpt.com elige la opción del selector de inteligencia que coincida con el texto (por defecto "pro"). Si no está en tu cuenta, no cambia nada.'
  },
  claude: {
    label: 'Claude',
    url: 'claude.ai',
    defaults: { enabled: true, modelQuery: 'opus', thinking: 'high' },
    supportsThinking: true,
    hint: 'Al abrir claude.ai elige el modelo que coincida (por defecto "opus") y activa "Adaptive thinking" si existe. "Bajo" lo desactiva; "No tocar" lo deja como está.'
  },
  deepseek: {
    label: 'DeepSeek',
    url: 'chat.deepseek.com',
    defaults: { enabled: true, modelQuery: 'expert', thinking: 'high' },
    supportsThinking: true,
    hint: 'Al abrir chat.deepseek.com elige el modo (por defecto "expert") y activa DeepThink si existe. "Bajo" apaga DeepThink; "No tocar" no lo toca.'
  },
  zai: {
    label: 'Z.ai (GLM)',
    url: 'chat.z.ai',
    defaults: { enabled: true, modelQuery: 'GLM-5.4', thinking: 'off' },
    supportsThinking: false,
    hint: 'Al abrir chat.z.ai elige el modelo GLM que coincida con el texto (por defecto "GLM-5.4"), solo si está disponible en tu cuenta.'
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
    // URL no accesible para esta pestaña
  }
  return null;
}

function showResult(result) {
  if (!result) {
    resultEl.textContent = 'Sin datos todavía.';
    resultEl.className = 'result';
    return;
  }
  const time = result.at
    ? new Date(result.at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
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
    tabInfoEl.textContent = `Abrí una pestaña de ${def.url} para aplicar desde acá.`;
    return;
  }
  try {
    const state = await chrome.tabs.sendMessage(activeTab.id, { type: 'AI_GET_STATE' });
    if (!state) {
      tabInfoEl.textContent = `Pestaña actual: ${def.label}`;
    } else if (!state.pickerFound) {
      tabInfoEl.textContent = `Pestaña actual: ${def.label} (todavía no cargó el selector)`;
    } else {
      tabInfoEl.textContent = `Pestaña actual: ${def.label} · selector detectado` +
        (state.appliedNow ? ' · ya aplicado' : '');
    }
  } catch {
    tabInfoEl.textContent = `Pestaña actual: ${def.label} (recargá la página para activar la extensión)`;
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
    // Guardamos el formato nuevo para que el content script y el popup coincidan.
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
    // sin storage no hay nada que guardar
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
  applyNowEl.textContent = 'Aplicando...';
  try {
    await saveCurrentSite();
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw Object.assign(new Error('No hay pestaña activa'), { userFacing: true });
    const tabSite = siteIdFromTab(tab);
    if (!tabSite) throw Object.assign(new Error('Sitio no soportado'), { userFacing: true });
    if (tabSite !== siteId) {
      throw Object.assign(new Error(`La pestaña activa es ${SITE_DEFS[tabSite].label}, no ${SITE_DEFS[siteId].label}`),
        { userFacing: true });
    }
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'AI_APPLY_NOW' });
    if (!response) {
      showResult({ ok: false, message: 'Sin respuesta de la página' });
    } else {
      showResult(response);
    }
    await refreshTabInfo();
  } catch (err) {
    showResult({
      ok: false,
      message: err?.userFacing
        ? err.message
        : 'Abrí una pestaña de Gemini, ChatGPT, Claude, DeepSeek o Z.ai y volvé a intentar'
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
