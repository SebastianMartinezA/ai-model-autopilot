(() => {
  'use strict';

  if (window.__aiModelAutoLoaded) return;
  window.__aiModelAutoLoaded = true;

  const LEVEL_ORDER = ['low', 'medium', 'high'];
  const LEVEL_WORD = {
    low: /^(low|bajo|baja|min|mínimo|minimo|light|低)\b/i,
    medium: /^(medium|medio|media|standard|estándar|estandar|中)\b/i,
    high: /^(high|alto|alta|max|máximo|maximo|extended|extendido|elevado|高)\b/i
  };
  const MENU_ITEM_SELECTOR =
    '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="radio"], input[type="radio"]';
  const SUBMENU_TRIGGER_SELECTOR = '[aria-haspopup="menu"], [aria-haspopup="true"]';
  const COMPOSER_SELECTOR = 'input-container, .input-area-container, [data-test-id="input-area"]';
  const EDITOR_SELECTOR =
    '[role="textbox"], .ql-editor, textarea, [contenteditable="true"], #prompt-textarea, [data-testid="prompt-textarea"]';
  const DECORATION_SELECTOR =
    '.picker-secondary-text, mat-icon, svg, [role="img"], [data-mat-icon-name], [fonticon], .material-icons, img';
  const MODEL_LIKE =
    /^(?:gemini\s*)?(?:\d+(?:\.\d+)*\s*)?(?:neon|argon|carbon|hydrogen|pro|flash(?:[- ]lite)?)$/i;
  const DEEPSEEK_ORDER = ['instant', 'expert', 'vision'];

  const POLL_MS = 100;
  const READY_TIMEOUT_MS = 30000;
  const STEP_TIMEOUT_MS = 4000;
  const RECOVERY_WINDOW_MS = 6000;
  const MAX_RECOVERIES = 2;

  const SITES = {
    gemini: {
      label: 'Gemini',
      url: 'gemini.google.com',
      defaults: { enabled: true, modelQuery: 'neon', thinking: 'high' },
      supportsThinking: true
    },
    chatgpt: {
      label: 'ChatGPT',
      url: 'chatgpt.com',
      defaults: { enabled: true, modelQuery: 'pro', thinking: 'off' },
      supportsThinking: false
    },
    claude: {
      label: 'Claude',
      url: 'claude.ai',
      defaults: { enabled: true, modelQuery: 'opus', thinking: 'high' },
      supportsThinking: true
    },
    deepseek: {
      label: 'DeepSeek',
      url: 'chat.deepseek.com',
      defaults: { enabled: true, modelQuery: 'expert', thinking: 'high' },
      supportsThinking: true
    },
    zai: {
      label: 'Z.ai (GLM)',
      url: 'chat.z.ai',
      defaults: { enabled: true, modelQuery: 'GLM-5.4', thinking: 'off' },
      supportsThinking: false
    }
  };

  function detectSiteId() {
    const host = location.hostname.toLowerCase();
    if (host === 'gemini.google.com') return 'gemini';
    if (host === 'chatgpt.com' || host === 'chat.openai.com' || host.endsWith('.chatgpt.com')) return 'chatgpt';
    if (host === 'claude.ai' || host.endsWith('.claude.ai')) return 'claude';
    if (host === 'chat.deepseek.com' || host === 'deepseek.com') return 'deepseek';
    if (host === 'chat.z.ai' || host === 'z.ai') return 'zai';
    return null;
  }

  const SITE_ID = detectSiteId();
  if (!SITE_ID) return;
  const SITE = SITES[SITE_ID];
  const STATUS_KEY = `result_${SITE_ID}`;

  let settings = { ...SITE.defaults };
  let gemTarget = settings;
  let runToken = 0;
  let applyingToken = null;
  let watchActive = false;
  let cancelledByUser = false;
  let recoveries = 0;
  let watchTimer = null;
  let watchObserver = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function normalize(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function matchesQuery(text, query) {
    const target = normalize(text).toLowerCase();
    const tokens = normalize(query).toLowerCase().split(' ').filter(Boolean);
    if (!target || !tokens.length) return false;
    return tokens.every((token) =>
      new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegex(token)}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(target)
    );
  }

  function isVisible(element) {
    if (!(element instanceof HTMLElement)) return false;
    if (!element.getClientRects().length) return false;
    for (let node = element; node instanceof HTMLElement && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' ||
          node.getAttribute('aria-hidden') === 'true') {
        return false;
      }
    }
    return true;
  }

  function isControlEnabled(element) {
    return Boolean(element && !element.disabled &&
      element.getAttribute('aria-disabled') !== 'true' &&
      element.getAttribute('aria-busy') !== 'true');
  }

  async function waitFor(fn, timeoutMs, intervalMs = POLL_MS, isCancelled) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (isCancelled?.()) return null;
      try {
        const value = fn();
        if (value) return value;
      } catch {
        // The DOM re-renders in the meantime; keep retrying.
      }
      if (Date.now() >= deadline) return null;
      await sleep(intervalMs);
    }
  }

  function getEditor() {
    const editors = Array.from(document.querySelectorAll(EDITOR_SELECTOR)).filter((element) =>
      isVisible(element) && (element instanceof HTMLTextAreaElement || element.isContentEditable)
    );
    return editors[0] || null;
  }

  function readPickerText(picker, skipBadge) {
    function walk(node) {
      if (node.nodeType === 3) return node.textContent || '';
      if (node.nodeType !== 1) return '';
      if (node.matches?.(skipBadge ? DECORATION_SELECTOR : '.picker-secondary-text, mat-icon, svg, [role="img"], img')) {
        return '';
      }
      return Array.from(node.childNodes || []).map(walk).join(' ');
    }
    return normalize(walk(picker));
  }

  function getPickerModelText(picker) {
    return readPickerText(picker, true) || normalize(picker.getAttribute('aria-label'));
  }

  function looksLikeModelName(text) {
    const t = normalize(text);
    if (!t) return false;
    if (t.length > 30) return false;
    if (t.split(' ').length > 4) return false;
    if (/[.!?]$/.test(t)) return false;
    return true;
  }

  // A secondary line that is a real model code ("4 Neon", "Neon", "Gemini 3 Pro"),
  // not prose like "Try Neon instead" or "Recommended if Neon is unavailable".
  // Gemini 2026 shows the bare code ("Neon") under a descriptive title.
  function looksLikeModelCode(text) {
    const t = normalize(text);
    if (!looksLikeModelName(t)) return false;
    if (/^\d+(?:\.\d+)*\s+\p{L}/u.test(t)) return true;
    if (/^\p{Lu}\p{L}*$/u.test(t)) return true;
    if (/^(?:gemini|gemma|gpt|chatgpt|claude|opus|sonnet|haiku|glm|deepseek)\b/i.test(t) && /\d/.test(t)) {
      return true;
    }
    return false;
  }

  function getItemCodeCandidates(item) {
    const labels = [];
    for (const sel of ['.sublabel', '.mdc-list-item__secondary-text']) {
      item.querySelectorAll(sel).forEach((node) => {
        const text = normalize(node.textContent);
        if (looksLikeModelCode(text)) labels.push(text);
      });
    }
    return [...new Set(labels)];
  }

  // Model names come from the primary label plus verified model-code secondary
  // lines. Free-form descriptions are ignored to avoid false positives.
  function getItemNameCandidates(item) {
    const labels = [];
    for (const sel of ['.label', '.mdc-list-item__primary-text']) {
      item.querySelectorAll(sel).forEach((node) => labels.push(normalize(node.textContent)));
    }
    labels.push(...getItemCodeCandidates(item));
    const aria = normalize(item.getAttribute('aria-label'));
    if (aria) labels.push(aria);
    const inner = String(item.innerText || item.textContent || '');
    const lines = inner.split(/\n+/).map(normalize).filter(Boolean);
    if (lines.length) labels.push(lines[0]);
    return [...new Set(labels.filter(looksLikeModelName))];
  }

  function matchesModelItem(item, query) {
    return getItemNameCandidates(item).some((label) => matchesQuery(label, query));
  }

  function getItemText(item) {
    return normalize(item.getAttribute('aria-label') || item.textContent);
  }

  function getItemLabelText(item) {
    const lines = String(item.innerText || item.textContent || '').split(/\n+/).map(normalize).filter(Boolean);
    return lines[0] || normalize(item.getAttribute('aria-label')) || normalize(item.textContent);
  }

  function getSiteModeId(item) {
    const modeId = item.getAttribute('data-mode-id') ||
      /^bard-mode-option-(.+)$/.exec(item.getAttribute('data-test-id') || '')?.[1];
    return modeId && /^[a-z0-9_.:-]{1,100}$/i.test(modeId) ? modeId : null;
  }

  function isSubmenuTrigger(item) {
    return item.matches(SUBMENU_TRIGGER_SELECTOR) || Boolean(item.querySelector(SUBMENU_TRIGGER_SELECTOR));
  }

  function isRadioLike(item) {
    return item.getAttribute('role') === 'menuitemradio' || item.getAttribute('role') === 'radio' ||
      item.matches('input[type="radio"]') || Boolean(item.querySelector('input[type="radio"]'));
  }

  function getSelectedState(item) {
    for (const attribute of ['aria-checked', 'aria-selected', 'aria-pressed']) {
      if (item.getAttribute(attribute) === 'true') return true;
    }
    if (item.getAttribute('data-selected') === 'true') return true;
    const state = item.getAttribute('data-state');
    if (state === 'checked' || state === 'on' || state === 'active') return true;
    const input = item.matches('input[type="radio"], input[type="checkbox"]')
      ? item
      : item.querySelector('input[type="radio"], input[type="checkbox"]');
    if (input) return Boolean(input.checked);
    if (item.classList.contains('selected')) return true;
    return Boolean(item.querySelector('.selected, mat-icon[data-mat-icon-name="check"]'));
  }

  function isItemLocked(item) {
    if (!item) return true;
    if (!isControlEnabled(item)) return true;
    if (item.disabled || item.hasAttribute('disabled') || item.getAttribute('aria-disabled') === 'true') return true;
    if (item.querySelector('[aria-disabled="true"], [disabled], [data-disabled="true"]')) return true;
    if ((getSiteModeId(item) || '').startsWith('upsell_')) return true;
    const icons = Array.from(item.querySelectorAll(
      'mat-icon, [data-mat-icon-name], [fonticon], [data-testid*="lock"], [data-icon*="lock"]'
    ));
    for (const icon of icons) {
      const name = normalize(
        icon.getAttribute('data-mat-icon-name') || icon.getAttribute('fonticon') ||
        icon.getAttribute('aria-label') || icon.textContent
      );
      if (/^(lock|lock_outline|locked)$/i.test(name)) return true;
      if (/lock/i.test(icon.getAttribute('data-testid') || '') || /lock/i.test(icon.getAttribute('data-icon') || '')) {
        return true;
      }
    }
    const upgrade = Array.from(item.querySelectorAll('button, [role="button"], a')).some((el) =>
      /upgrade|mejorar|actualizar|hazte plus|get plus|升级/i.test(normalize(el.textContent))
    );
    if (upgrade) return true;
    return false;
  }

  function clickElement(element) {
    try {
      element.scrollIntoView({ block: 'nearest' });
    } catch {
      // noop
    }
    if (element instanceof HTMLElement) {
      const base = { bubbles: true, cancelable: true, button: 0 };
      const pointer = { ...base, pointerType: 'mouse', isPrimary: true };
      if (typeof PointerEvent === 'function') {
        element.dispatchEvent(new PointerEvent('pointerdown', pointer));
      }
      element.dispatchEvent(new MouseEvent('mousedown', base));
      if (typeof PointerEvent === 'function') {
        element.dispatchEvent(new PointerEvent('pointerup', pointer));
      }
      element.dispatchEvent(new MouseEvent('mouseup', base));
    }
    element.click();
  }

  function hoverElement(element) {
    for (const type of ['mouseover', 'mouseenter', 'mousemove']) {
      element.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter', cancelable: true }));
    }
  }

  function escapeMenu(element) {
    element.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
    }));
  }

  function getVisibleOverlayItems() {
    return Array.from(document.querySelectorAll(
      '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [data-testid="composer-intelligence-picker-content"]'
    )).filter(isVisible);
  }

  async function closeOverlay() {
    const anchors = [document.activeElement, ...getVisibleOverlayItems(), document.body, document.documentElement]
      .filter(Boolean);
    for (const anchor of anchors) {
      try {
        escapeMenu(anchor);
      } catch {
        // noop
      }
    }
    let closed = await waitFor(() => getVisibleOverlayItems().length === 0, 1200);
    if (!closed) {
      for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
        document.body.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, clientX: 2, clientY: 2
        }));
      }
      closed = await waitFor(() => getVisibleOverlayItems().length === 0, 900);
    }
    return closed;
  }

  async function report(ok, message, extra = {}, token = null) {
    const payload = { ok, message, at: Date.now(), url: location.href, ...extra };
    console.debug('[AI Model Autopilot]', SITE_ID, message);
    if (token !== null && token !== runToken) return payload;
    try {
      await chrome.storage.local.set({ [STATUS_KEY]: payload });
    } catch {
      // Storage can fail if the extension was reloaded.
    }
    return payload;
  }

  async function cancelledResult(token) {
    if (token === runToken) {
      return report(false, 'Cancelled by user interaction', { cancelled: true }, token);
    }
    return { ok: false, cancelled: true, message: 'Cancelled', at: Date.now(), url: location.href };
  }

  // ---------------------------------------------------------------------------
  // Gemini: model menu + thinking-level submenu/options
  // ---------------------------------------------------------------------------

  function looksLikeModelPicker(button) {
    const label = button.getAttribute('aria-label') || '';
    if (/mode picker|model picker|selector de modo|elegir modelo|elegir modo/i.test(label)) return true;
    return /(?:^|\b)(neon|argon|carbon|hydrogen|flash|pro|auto)(?:\b|$)/i.test(getPickerModelText(button));
  }

  function findGeminiPicker() {
    const candidates = Array.from(document.querySelectorAll(
      'button.input-area-switch, button[aria-haspopup="menu"], button[aria-haspopup="true"], [role="button"][aria-haspopup="menu"]'
    )).filter(isVisible);

    const byClass = candidates.filter((button) => button.classList.contains('input-area-switch'));
    if (byClass.length === 1) return byClass[0];

    const byLabel = candidates.filter((button) =>
      /mode picker|model picker|selector de modo|elegir modelo|elegir modo/i.test(button.getAttribute('aria-label') || '')
    );
    if (byLabel.length === 1) return byLabel[0];

    for (const composer of Array.from(document.querySelectorAll(COMPOSER_SELECTOR)).filter(isVisible)) {
      const local = candidates.filter((button) => composer.contains(button) && looksLikeModelPicker(button));
      if (local.length === 1) return local[0];
    }

    const fallback = candidates.filter(looksLikeModelPicker);
    return fallback.length === 1 ? fallback[0] : null;
  }

  function isGeminiModelItem(item) {
    if (getSiteModeId(item)) return true;
    if (item.matches?.(SUBMENU_TRIGGER_SELECTOR)) return false;
    if (matchesModelItem(item, gemTarget.modelQuery)) return true;
    if (getItemCodeCandidates(item).length) return true;
    const primary = normalize(item.querySelector('.label, .mdc-list-item__primary-text')?.textContent);
    if (primary && MODEL_LIKE.test(primary)) return true;
    return false;
  }

  function isGeminiThinkingOption(item) {
    if (isGeminiModelItem(item) || isSubmenuTrigger(item) || getSiteModeId(item)) return false;
    return isRadioLike(item) || LEVEL_ORDER.some((level) => LEVEL_WORD[level].test(getItemText(item)));
  }

  function getVisibleGeminiMenus() {
    return Array.from(document.querySelectorAll('[data-test-id="gem-mode-menu"], [role="menu"]')).filter(isVisible);
  }

  function getGeminiMenuItems(menu) {
    if (!menu) return [];
    const items = Array.from(menu.querySelectorAll(`${MENU_ITEM_SELECTOR}, ${SUBMENU_TRIGGER_SELECTOR}`))
      .filter(isVisible);
    return items.filter((item) => !items.some((other) => other !== item && other.contains(item)));
  }

  function findGeminiMenu(picker) {
    if (!picker) return null;
    const controlledIds = (picker.getAttribute('aria-controls') || '').split(/\s+/).filter(Boolean);
    for (const id of controlledIds) {
      const element = document.getElementById(id);
      if (element && isVisible(element)) return element;
    }
    const visible = getVisibleGeminiMenus();
    const exact = visible.filter((menu) => menu.getAttribute('data-test-id') === 'gem-mode-menu');
    if (exact.length) return exact[0];
    if (picker.getAttribute('aria-expanded') !== 'true') return null;
    const useful = visible.filter((menu) => getGeminiMenuItems(menu).length);
    if (useful.length === 1) return useful[0];
    const withModels = useful.filter((menu) => getGeminiMenuItems(menu).some(isGeminiModelItem));
    return withModels.length === 1 ? withModels[0] : null;
  }

  async function openGeminiMenu(picker, isCancelled = () => false) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (isCancelled()) return null;
      picker = findGeminiPicker() || picker;
      if (!picker) return null;
      if (picker.getAttribute('aria-expanded') === 'true' || findGeminiMenu(picker)) {
        const opened = await waitFor(() => {
          const menu = findGeminiMenu(findGeminiPicker() || picker);
          return menu && getGeminiMenuItems(menu).length ? menu : null;
        }, 800, POLL_MS, isCancelled);
        if (isCancelled()) return null;
        if (opened) return opened;
      }
      if (isCancelled()) return null;
      clickElement(picker);
      const menu = await waitFor(() => {
        const currentPicker = findGeminiPicker() || picker;
        const found = findGeminiMenu(currentPicker);
        return found && getGeminiMenuItems(found).length ? found : null;
      }, 1500, POLL_MS, isCancelled);
      if (isCancelled()) return null;
      if (menu) return menu;
    }
    return null;
  }

  async function closeGeminiMenu() {
    const menus = getVisibleGeminiMenus().reverse();
    for (const menu of menus) escapeMenu(menu);
    const picker = findGeminiPicker();
    if (picker?.getAttribute('aria-expanded') === 'true') {
      escapeMenu(findGeminiMenu(picker) || picker);
    }
    let closed = await waitFor(() =>
      getVisibleGeminiMenus().length === 0 && (!findGeminiPicker() || findGeminiPicker().getAttribute('aria-expanded') !== 'true'),
    1200);
    if (!closed) {
      for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
        document.body.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, clientX: 2, clientY: 2
        }));
      }
      closed = await waitFor(() =>
        getVisibleGeminiMenus().length === 0 && (!findGeminiPicker() || findGeminiPicker().getAttribute('aria-expanded') !== 'true'),
      900);
    }
    if (!closed) {
      const current = findGeminiPicker();
      if (current?.getAttribute('aria-expanded') === 'true') clickElement(current);
      await sleep(200);
    }
  }

  function getBadgeText(picker) {
    return normalize(picker?.querySelector('.picker-secondary-text')?.textContent);
  }

  function badgeMatchesLevel(badge, level) {
    const text = normalize(badge).toLowerCase();
    if (!text) return level === 'low';
    return LEVEL_WORD[level].test(text);
  }

  function isGeminiApplied(picker, targetSettings) {
    if (!picker) return false;
    const modelShown = matchesQuery(getPickerModelText(picker), targetSettings.modelQuery);
    if (!modelShown) return false;
    if (targetSettings.thinking === 'off') return true;
    return badgeMatchesLevel(getBadgeText(picker), targetSettings.thinking);
  }

  function getLevelLabel(item) {
    const primary = item.querySelector('.label, .mdc-list-item__primary-text');
    if (primary) return normalize(primary.textContent);
    function walk(node) {
      if (node.nodeType === 3) return node.textContent || '';
      if (node.nodeType !== 1) return '';
      if (node.matches?.('.sublabel, .description, .mdc-list-item__secondary-text, mat-icon, svg, [role="img"]')) return '';
      return Array.from(node.childNodes || []).map(walk).join(' ');
    }
    return normalize(walk(item)) || getItemText(item);
  }

  function pickThinkingOption(options, level) {
    const labels = options.map(getLevelLabel);
    const byWord = new Map();
    labels.forEach((text, index) => {
      for (const candidate of LEVEL_ORDER) {
        if (LEVEL_WORD[candidate].test(text) && !byWord.has(candidate)) byWord.set(candidate, index);
      }
    });
    if (byWord.has(level)) {
      const index = byWord.get(level);
      return { item: options[index], index, label: labels[index] };
    }
    // Only map by position when there are exactly 3 options and no recognizable labels
    // usa vocabulario conocido (ej. interfaz en otro idioma).
    if (options.length === 3 && byWord.size === 0) {
      const index = LEVEL_ORDER.indexOf(level);
      if (index >= 0) return { item: options[index], index, label: labels[index] };
    }
    return null;
  }

  function findThinkingSubmenu(trigger, mainMenu) {
    const ids = `${trigger.getAttribute('aria-controls') || ''} ${trigger.getAttribute('aria-owns') || ''}`
      .trim().split(/\s+/).filter(Boolean);
    for (const id of ids) {
      const element = document.getElementById(id);
      if (element && isVisible(element)) return element;
    }
    const triggerId = trigger.getAttribute('id');
    const menus = Array.from(document.querySelectorAll('[role="menu"]')).filter(isVisible);
    const linked = menus.find((menu) =>
      menu !== mainMenu && !menu.contains(mainMenu) &&
      (trigger.contains(menu) || (triggerId && (menu.getAttribute('aria-labelledby') || '').split(/\s+/).includes(triggerId)))
    );
    if (linked) return linked;
    if (trigger.getAttribute('aria-expanded') === 'true') {
      const overlays = menus.filter((menu) =>
        menu !== mainMenu && !menu.contains(mainMenu) && getGeminiMenuItems(menu).some(isGeminiThinkingOption)
      );
      if (overlays.length === 1) return overlays[0];
    }
    return null;
  }

  async function applyGeminiThinking(targetSettings, isCancelled) {
    let sawSelected = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
      const picker = findGeminiPicker();
      if (!picker) return { ok: false, message: 'Model selector not found' };
      const menu = await openGeminiMenu(picker, isCancelled);
      if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
      if (!menu) return { ok: false, message: 'Model menu did not open' };
      const items = await waitFor(() => {
        const list = getGeminiMenuItems(findGeminiMenu(findGeminiPicker() || picker) || menu);
        return list.some(isGeminiModelItem) ? list : null;
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
      if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
      if (!items) {
        await closeGeminiMenu();
        return { ok: false, message: 'Could not read the thinking menu' };
      }

      let container = menu;
      let options = null;
      const triggers = items.filter((item) => !isGeminiModelItem(item) && isSubmenuTrigger(item));
      const trigger = triggers.find((item) =>
        /thinking|pensamiento|razonamiento|reasoning|effort|esfuerzo/i.test(getItemText(item))
      ) || (triggers.length === 1 ? triggers[0] : null);
      if (trigger) {
        if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
        hoverElement(trigger);
        clickElement(trigger);
        const submenu = await waitFor(() => findThinkingSubmenu(trigger, menu), STEP_TIMEOUT_MS, POLL_MS, isCancelled);
        if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
        if (submenu) {
          container = submenu;
          options = getGeminiMenuItems(submenu).filter((item) =>
            !isGeminiModelItem(item) && !isSubmenuTrigger(item) && isRadioLike(item)
          );
          if (!options.length) options = getGeminiMenuItems(submenu).filter(isGeminiThinkingOption);
        }
      }
      if (!options || !options.length) {
        const inline = items.filter(isGeminiThinkingOption);
        if (inline.length >= 1 && inline.length <= 3) {
          container = menu;
          options = inline;
        }
      }
      if (!options || !options.length) {
        const legacy = items.find((item) =>
          !isGeminiModelItem(item) && !isSubmenuTrigger(item) &&
          /extended|thinking|extendido|pensamiento/i.test(getItemText(item))
        );
        if (legacy) {
          if (isItemLocked(legacy)) {
            await closeGeminiMenu();
            return { ok: false, thinkingUnavailable: true,
              message: 'Extended thinking is not available for your account' };
          }
          const want = targetSettings.thinking !== 'low';
          if (getSelectedState(legacy) !== want) {
            clickElement(legacy);
            const clicked = await waitFor(
              () => getSelectedState(legacy) === want || !isVisible(legacy),
              STEP_TIMEOUT_MS, POLL_MS, isCancelled);
            if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
            let confirmed = Boolean(clicked && getSelectedState(legacy) === want);
            if (!confirmed) {
              // If the menu closed, reopen it and verify the real state.
              const currentPicker = findGeminiPicker();
              if (currentPicker) {
                const reopened = await openGeminiMenu(currentPicker, isCancelled);
                if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
                if (reopened) {
                  const list = await waitFor(() => {
                    const l = getGeminiMenuItems(findGeminiMenu(findGeminiPicker() || currentPicker) || reopened);
                    return l.some(isGeminiModelItem) ? l : null;
                  }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
                  if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
                  const legacyNow = (list || []).find((item) =>
                    !isGeminiModelItem(item) && !isSubmenuTrigger(item) &&
                    /extended|thinking|extendido|pensamiento/i.test(getItemText(item))
                  );
                  confirmed = Boolean(legacyNow && getSelectedState(legacyNow) === want);
                }
              }
            }
            if (!confirmed) {
              await closeGeminiMenu();
              return { ok: false, message: 'Gemini did not confirm the thinking level' };
            }
          }
          await closeGeminiMenu();
          if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
          return { ok: true, message: 'Thinking level applied' };
        }
        await closeGeminiMenu();
        return { ok: false, noLevels: true, message: 'This model does not offer thinking levels' };
      }

      const choice = pickThinkingOption(options, targetSettings.thinking);
      if (!choice?.item) {
        await closeGeminiMenu();
        return {
          ok: false, thinkingUnavailable: true,
          message: `Thinking level "${targetSettings.thinking}" is not available for this model`
        };
      }
      if (isItemLocked(choice.item)) {
        await closeGeminiMenu();
        return {
          ok: false, thinkingUnavailable: true,
          message: `Level ${targetSettings.thinking} is not available for your account`
        };
      }
      if (getSelectedState(choice.item)) {
        await closeGeminiMenu();
        return { ok: true, message: 'Thinking level applied' };
      }

      clickElement(choice.item);
      const confirmed = await waitFor(() => {
        const currentPicker = findGeminiPicker();
        const badge = getBadgeText(currentPicker);
        if (badge && badgeMatchesLevel(badge, targetSettings.thinking)) return true;
        if (badge && choice.label && normalize(badge).toLowerCase() === normalize(choice.label).toLowerCase()) return true;
        if (targetSettings.thinking === 'low' && !badge && currentPicker &&
            currentPicker.getAttribute('aria-expanded') !== 'true' &&
            matchesQuery(getPickerModelText(currentPicker), targetSettings.modelQuery)) return true;
        const liveOptions = getGeminiMenuItems(container).filter((item) =>
          !isGeminiModelItem(item) && isRadioLike(item)
        );
        if (liveOptions.length === options.length && liveOptions[choice.index] && getSelectedState(liveOptions[choice.index])) {
          sawSelected = true;
        }
        if (sawSelected && currentPicker?.getAttribute('aria-expanded') !== 'true') return true;
        return false;
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);

      if (isCancelled()) return { ok: false, cancelled: true, message: 'Cancelled' };
      if (confirmed) {
        await closeGeminiMenu();
        return { ok: true, message: 'Thinking level applied' };
      }
      await closeGeminiMenu();
    }
    return { ok: false, message: 'Gemini did not confirm the thinking level' };
  }

  async function performGeminiSwitch(targetSettings, token) {
    gemTarget = targetSettings;
    const isCancelled = () => token !== runToken || cancelledByUser;
    let picker = findGeminiPicker();
    const menu = await openGeminiMenu(picker, isCancelled);
    if (isCancelled()) {
      await closeGeminiMenu();
      return cancelledResult(token);
    }
    if (!menu) return report(false, 'Model menu did not open', {}, token);
    const items = await waitFor(() => {
      const list = getGeminiMenuItems(findGeminiMenu(findGeminiPicker() || picker) || menu);
      return list.some(isGeminiModelItem) ? list : null;
    }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    if (isCancelled()) {
      await closeGeminiMenu();
      return cancelledResult(token);
    }
    if (!items) {
      await closeGeminiMenu();
      return report(false, 'Model menu did not load', {}, token);
    }

    const matches = items.filter((item) => matchesModelItem(item, targetSettings.modelQuery));
    if (!matches.length) {
      await closeGeminiMenu();
      return report(false, `Could not find "${targetSettings.modelQuery}" in your model menu`, { unavailable: true }, token);
    }
    const available = matches.filter((item) => !isItemLocked(item));
    if (!available.length) {
      await closeGeminiMenu();
      return report(false, `"${getItemLabelText(matches[0]).slice(0, 40)}" is not available for your account`,
        { unavailable: true }, token);
    }

    picker = findGeminiPicker();
    const target = available[0];
    const currentModelShown = picker && matchesQuery(getPickerModelText(picker), targetSettings.modelQuery);
    const alreadySelected = currentModelShown || getSelectedState(target);

    if (!alreadySelected) {
      clickElement(target);
      const confirmed = await waitFor(() => {
        const current = findGeminiPicker();
        return current && isControlEnabled(current) &&
          matchesQuery(getPickerModelText(current), targetSettings.modelQuery);
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
      if (isCancelled()) {
        await closeGeminiMenu();
        return cancelledResult(token);
      }
      if (!confirmed) {
        await closeGeminiMenu();
        return report(false, 'Gemini did not confirm the model change', {}, token);
      }
      await sleep(250);
    }
    await closeGeminiMenu();

    const modelName = getItemLabelText(target).slice(0, 60);
    if (targetSettings.thinking === 'off') {
      return report(true, `Model applied: ${modelName}`, { already: alreadySelected }, token);
    }
    const thinking = await applyGeminiThinking(targetSettings, isCancelled);
    if (isCancelled() || thinking.cancelled) {
      await closeGeminiMenu();
      return cancelledResult(token);
    }
    if (thinking.ok) {
      return report(true, `Applied: ${targetSettings.modelQuery} · thinking ${targetSettings.thinking}`, {}, token);
    }
    if (thinking.noLevels) {
      return report(true, `Model applied: ${targetSettings.modelQuery} (no thinking levels)`,
        { noLevels: true }, token);
    }
    if (thinking.thinkingUnavailable) {
      return report(false, thinking.message, { partial: true, unavailable: true }, token);
    }
    return report(false, thinking.message, { partial: true }, token);
  }

  // ---------------------------------------------------------------------------
  // Claude: model menuitemradio dropdown + "Adaptive thinking" toggle
  // ---------------------------------------------------------------------------

  function findClaudePicker() {
    const direct = Array.from(document.querySelectorAll('[data-testid="model-selector-dropdown"]')).filter(isVisible);
    if (direct.length === 1) return direct[0];
    const cands = Array.from(document.querySelectorAll(
      'button[aria-haspopup="menu"], button[aria-haspopup="true"], button[aria-haspopup="listbox"]'
    )).filter(isVisible).filter((b) => {
      const label = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-testid') || ''}`;
      return /model|modelo/i.test(label) ||
        /\b(opus|sonnet|haiku)\b/i.test(getPickerModelText(b));
    });
    return cands.length === 1 ? cands[0] : null;
  }

  function getClaudeMenuItems() {
    const items = Array.from(document.querySelectorAll(
      '[role="menuitemradio"], div[role="menuitem"], button[role="menuitem"], [role="menuitemcheckbox"]'
    )).filter(isVisible);
    return items.filter((item) => !items.some((other) => other !== item && other.contains(item)));
  }

  function getClaudeToggle(items) {
    return items.find((item) =>
      !item.querySelector('[role="menuitemradio"]') &&
      /adaptive thinking|extended thinking|thinking|pensamiento/i.test(
        normalize(item.innerText || item.textContent)
      )
    ) || null;
  }

  function claudeEffortFromText(text) {
    const t = normalize(text).toLowerCase();
    if (/\b(low|bajo|baja)\b/.test(t)) return 'low';
    if (/\b(medium|medio|media)\b/.test(t)) return 'medium';
    if (/\b(high|alto|alta|extra|max|máximo|maximo)\b/.test(t)) return 'high';
    return null;
  }

  function getClaudeEffortTrigger(items) {
    return items.find((item) =>
      item.getAttribute('role') === 'menuitem' &&
      !item.querySelector('[role="menuitemradio"]') &&
      /\beffort\b/i.test(normalize(item.innerText || item.textContent))
    ) || null;
  }

  async function runClaudeFlow(s, token, isCancelled) {
    const picker = await waitFor(findClaudePicker, READY_TIMEOUT_MS, 300, isCancelled);
    if (token !== runToken) return { ok: false, cancelled: true, message: 'Cancelled' };
    if (cancelledByUser) return cancelledResult(token);
    if (!picker) {
      return report(false, 'Claude model selector not found', { unavailable: true }, token);
    }
    if (s.thinking === 'off' && matchesQuery(getPickerModelText(picker), s.modelQuery)) {
      return report(true, `Already on ${s.modelQuery}`, { already: true }, token);
    }
    let items = getClaudeMenuItems();
    if (!items.some((it) => it.getAttribute('role') === 'menuitemradio')) {
      clickElement(picker);
      items = await waitFor(() => {
        const list = getClaudeMenuItems();
        return list.some((it) => it.getAttribute('role') === 'menuitemradio') ? list : null;
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    }
    if (isCancelled()) {
      await closeOverlay();
      return cancelledResult(token);
    }
    if (!items) {
      await closeOverlay();
      return report(false, 'Claude model menu did not open', {}, token);
    }
    const modelItems = items.filter((it) => it.getAttribute('role') === 'menuitemradio');
    const matches = modelItems.filter((it) => matchesModelItem(it, s.modelQuery));
    if (!matches.length) {
      await closeOverlay();
      return report(false, `Could not find "${s.modelQuery}" in Claude`, { unavailable: true }, token);
    }
    const target = matches.find((it) => !isItemLocked(it));
    if (!target) {
      await closeOverlay();
      return report(false, `"${getItemLabelText(matches[0]).slice(0, 40)}" is not available for your account`,
        { unavailable: true }, token);
    }
    const targetName = getItemLabelText(target).slice(0, 60);
    let changed = false;
    if (getSelectedState(target) !== true) {
      clickElement(target);
      changed = true;
      const confirmed = await waitFor(() => {
        const p = findClaudePicker();
        if (p && matchesQuery(getPickerModelText(p), s.modelQuery)) return true;
        const menuNow = getClaudeMenuItems();
        const again = menuNow.find((it) =>
          it.getAttribute('role') === 'menuitemradio' && matchesModelItem(it, s.modelQuery)
        );
        return Boolean(again && getSelectedState(again) === true);
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
      if (isCancelled()) {
        await closeOverlay();
        return cancelledResult(token);
      }
      if (!confirmed) {
        await closeOverlay();
        return report(false, 'Claude did not confirm the model change', {}, token);
      }
    }
    if (s.thinking === 'off') {
      await closeOverlay();
      return report(true, `Model applied: ${targetName}`, { already: !changed }, token);
    }
    items = getClaudeMenuItems();
    if (!items.some((it) => it.getAttribute('role') === 'menuitemradio')) {
      const p = findClaudePicker();
      if (p) clickElement(p);
      items = await waitFor(() => {
        const list = getClaudeMenuItems();
        return list.some((it) => it.getAttribute('role') === 'menuitemradio') ? list : null;
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    }
    if (isCancelled()) {
      await closeOverlay();
      return cancelledResult(token);
    }
    if (!items) {
      await closeOverlay();
      return report(false, 'Could not open Claude menu for thinking', { partial: true }, token);
    }
    await sleep(300);
    items = getClaudeMenuItems();
    if (!getClaudeEffortTrigger(items) && !getClaudeToggle(items)) {
      const richer = await waitFor(() => {
        const list = getClaudeMenuItems();
        return getClaudeEffortTrigger(list) || getClaudeToggle(list) ? list : null;
      }, 1800, 100, isCancelled);
      if (richer) items = richer;
    }
    const effortTrigger = getClaudeEffortTrigger(items);
    if (effortTrigger) {
      const currentPicker = findClaudePicker();
      const currentLevel = claudeEffortFromText(getPickerModelText(currentPicker || picker)) ||
        claudeEffortFromText(effortTrigger.innerText || effortTrigger.textContent);
      if (currentLevel !== s.thinking) {
        if (isItemLocked(effortTrigger)) {
          await closeOverlay();
          return report(false, 'Claude effort level is not available for your account',
            { partial: true, unavailable: true }, token);
        }
        clickElement(effortTrigger);
        const effortOptions = await waitFor(() => {
          const list = getClaudeMenuItems().filter((it) =>
            it.getAttribute('role') === 'menuitemradio' &&
            /^(low|medium|high|extra|max|bajo|medio|alto|máximo|maximo)\b/i.test(getItemLabelText(it))
          );
          return list.length ? list : null;
        }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
        if (isCancelled()) {
          await closeOverlay();
          return cancelledResult(token);
        }
        const choice = effortOptions ? pickThinkingOption(effortOptions, s.thinking) : null;
        if (!choice) {
          await closeOverlay();
          return report(false, `Claude effort level "${s.thinking}" is not available`, { partial: true }, token);
        }
        if (getSelectedState(choice.item) !== true) clickElement(choice.item);
        const confirmed = await waitFor(() => {
          const p = findClaudePicker();
          return Boolean(p && claudeEffortFromText(getPickerModelText(p)) === s.thinking);
        }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
        if (isCancelled()) {
          await closeOverlay();
          return cancelledResult(token);
        }
        if (!confirmed) {
          await closeOverlay();
          return report(false, 'Claude did not confirm the effort level', { partial: true }, token);
        }
      }
      await closeOverlay();
      return report(true, `Applied: ${targetName} · thinking ${s.thinking}`, {}, token);
    }
    const toggle = getClaudeToggle(items);
    if (!toggle) {
      await closeOverlay();
      return report(true, `Model applied: ${targetName} (no thinking option)`,
        { noLevels: true }, token);
    }
    if (isItemLocked(toggle)) {
      await closeOverlay();
      return report(false, 'Extended thinking is not available for your account',
        { partial: true, unavailable: true }, token);
    }
    const want = s.thinking !== 'low';
    if (getSelectedState(toggle) !== want) {
      clickElement(toggle);
      const clicked = await waitFor(() =>
        getSelectedState(toggle) === want || !isVisible(toggle),
      STEP_TIMEOUT_MS, POLL_MS, isCancelled);
      if (isCancelled()) {
        await closeOverlay();
        return cancelledResult(token);
      }
      let okToggle = Boolean(clicked && getSelectedState(toggle) === want);
      if (!okToggle) {
        // If the menu closed, reopen it and verify the real toggle.
        const p = findClaudePicker();
        if (p) clickElement(p);
        const reopened = await waitFor(() => {
          const list = getClaudeMenuItems();
          return list.some((it) => it.getAttribute('role') === 'menuitemradio') ? list : null;
        }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
        if (isCancelled()) {
          await closeOverlay();
          return cancelledResult(token);
        }
        const toggleNow = reopened ? getClaudeToggle(reopened) : null;
        okToggle = Boolean(toggleNow && getSelectedState(toggleNow) === want);
      }
      if (!okToggle) {
        await closeOverlay();
        return report(false, 'Claude did not confirm the thinking level', { partial: true }, token);
      }
    }
    await closeOverlay();
    return report(true, `Applied: ${targetName} · thinking ${s.thinking}`, {}, token);
  }

  // ---------------------------------------------------------------------------
  // ChatGPT: unified "intelligence" picker (Fast/Balanced/Advanced/.../Pro)
  // ---------------------------------------------------------------------------

  function findChatGptPicker() {
    const selectors = [
      'button[data-testid="model-switcher-dropdown-button"]',
      'button[aria-label*="model" i]',
      'button[aria-label*="intelligen" i]',
      'button[aria-label*="inteligencia" i]'
    ];
    for (const sel of selectors) {
      const all = Array.from(document.querySelectorAll(sel)).filter(isVisible);
      if (all.length === 1) return all[0];
      if (all.length > 1) {
        const inForm = all.filter((b) => b.closest('form'));
        if (inForm.length === 1) return inForm[0];
      }
    }
    const forms = Array.from(document.querySelectorAll('form')).filter(isVisible);
    for (const form of forms) {
      const local = Array.from(form.querySelectorAll('button[aria-haspopup="menu"], button[aria-haspopup="true"]'))
        .filter(isVisible)
        .filter((b) => /\b(pro|fast|balanced|advanced|very high|alto|medio|rápido)\b/i.test(getPickerModelText(b)));
      if (local.length === 1) return local[0];
    }
    return null;
  }

  function getChatGptMenuItems() {
    const containers = Array.from(document.querySelectorAll(
      '[data-testid="composer-intelligence-picker-content"], [role="menu"], [role="listbox"]'
    )).filter(isVisible);
    const items = [];
    for (const container of containers) {
      for (const item of container.querySelectorAll(
        '[role="menuitemradio"], [role="menuitem"], [role="menuitemcheckbox"], [data-testid^="model-switcher-"]'
      )) {
        if (isVisible(item) && !item.querySelector('[role="menuitemradio"], [role="menuitem"]')) {
          items.push(item);
        }
      }
    }
    if (!items.length) {
      for (const item of document.querySelectorAll('[role="menuitemradio"]')) {
        if (isVisible(item)) items.push(item);
      }
    }
    return [...new Set(items)];
  }

  async function runChatGptFlow(s, token, isCancelled) {
    const picker = await waitFor(findChatGptPicker, READY_TIMEOUT_MS, 300, isCancelled);
    if (token !== runToken) return { ok: false, cancelled: true, message: 'Cancelled' };
    if (cancelledByUser) return cancelledResult(token);
    if (!picker) {
      return report(false, 'ChatGPT model selector not found', { unavailable: true }, token);
    }
    if (matchesQuery(getPickerModelText(picker), s.modelQuery)) {
      return report(true, `Already on ${s.modelQuery}`, { already: true }, token);
    }
    let items = getChatGptMenuItems();
    if (!items.length) {
      clickElement(picker);
      items = await waitFor(() => {
        const list = getChatGptMenuItems();
        return list.some((it) =>
          it.getAttribute('role') === 'menuitemradio' || matchesModelItem(it, s.modelQuery)
        ) ? list : null;
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    }
    if (isCancelled()) {
      await closeOverlay();
      return cancelledResult(token);
    }
    if (!items) {
      await closeOverlay();
      return report(false, 'ChatGPT intelligence picker did not open', { unavailable: true }, token);
    }
    const matches = items.filter((it) => matchesModelItem(it, s.modelQuery));
    if (!matches.length) {
      await closeOverlay();
      return report(false, `Could not find "${s.modelQuery}" in ChatGPT`, { unavailable: true }, token);
    }
    const target = matches.find((it) => !isItemLocked(it));
    if (!target) {
      await closeOverlay();
      return report(false, `"${getItemLabelText(matches[0]).slice(0, 40)}" is not available for your account`,
        { unavailable: true }, token);
    }
    const targetName = getItemLabelText(target).slice(0, 60);
    if (getSelectedState(target) === true) {
      await closeOverlay();
      return report(true, `Already on ${targetName}`, { already: true }, token);
    }
    clickElement(target);
    const confirmed = await waitFor(() => {
      const p = findChatGptPicker();
      if (p && matchesQuery(getPickerModelText(p), s.modelQuery)) return true;
      const again = getChatGptMenuItems().find((it) => matchesModelItem(it, s.modelQuery));
      return Boolean(again && getSelectedState(again) === true);
    }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    if (isCancelled()) {
      await closeOverlay();
      return cancelledResult(token);
    }
    if (!confirmed) {
      await closeOverlay();
      return report(false, 'ChatGPT did not confirm the model change', {}, token);
    }
    await closeOverlay();
    return report(true, `Model applied: ${targetName}`, {}, token);
  }

  // ---------------------------------------------------------------------------
  // Z.ai (GLM): button.modelSelectorButton + menu with button[aria-label="model-item"]
  // ---------------------------------------------------------------------------

  function findZaiPicker() {
    const direct = Array.from(document.querySelectorAll('button.modelSelectorButton')).filter(isVisible);
    if (direct.length === 1) return direct[0];
    const cands = Array.from(document.querySelectorAll('button[aria-haspopup="menu"], button[aria-haspopup="listbox"]'))
      .filter(isVisible)
      .filter((b) => /select a model|model|modelo/i.test(b.getAttribute('aria-label') || '') ||
        /^glm-/i.test(getPickerModelText(b)));
    return cands.length === 1 ? cands[0] : null;
  }

  function getZaiMenuItems() {
    const items = [];
    for (const container of Array.from(document.querySelectorAll('[role="menu"], [role="listbox"]')).filter(isVisible)) {
      for (const item of container.querySelectorAll(
        'button[aria-label="model-item"], button[data-value], [role="menuitemradio"], [role="menuitem"]'
      )) {
        if (isVisible(item) && !item.querySelector('button')) items.push(item);
      }
    }
    for (const item of document.querySelectorAll('button[aria-label="model-item"][data-value]')) {
      if (isVisible(item)) items.push(item);
    }
    return [...new Set(items)];
  }

  async function runZaiFlow(s, token, isCancelled) {
    const picker = await waitFor(findZaiPicker, READY_TIMEOUT_MS, 300, isCancelled);
    if (token !== runToken) return { ok: false, cancelled: true, message: 'Cancelled' };
    if (cancelledByUser) return cancelledResult(token);
    if (!picker) {
      return report(false, 'Z.ai model selector not found', { unavailable: true }, token);
    }
    if (matchesQuery(getPickerModelText(picker), s.modelQuery)) {
      return report(true, `Already on ${s.modelQuery}`, { already: true }, token);
    }
    let items = getZaiMenuItems();
    if (!items.length) {
      clickElement(picker);
      items = await waitFor(() => {
        const list = getZaiMenuItems();
        return list.length ? list : null;
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    }
    if (isCancelled()) {
      await closeOverlay();
      return cancelledResult(token);
    }
    if (!items) {
      await closeOverlay();
      return report(false, 'Z.ai model selector did not open', { unavailable: true }, token);
    }
    const matches = items.filter((it) => matchesModelItem(it, s.modelQuery));
    if (!matches.length) {
      await closeOverlay();
      return report(false, `Could not find "${s.modelQuery}" in Z.ai`, { unavailable: true }, token);
    }
    const target = matches.find((it) => !isItemLocked(it));
    if (!target) {
      await closeOverlay();
      return report(false, `"${getItemLabelText(matches[0]).slice(0, 40)}" is not available for your account`,
        { unavailable: true }, token);
    }
    const targetName = getItemLabelText(target).slice(0, 60);
    if (getSelectedState(target) === true) {
      await closeOverlay();
      return report(true, `Already on ${targetName}`, { already: true }, token);
    }
    clickElement(target);
    const confirmed = await waitFor(() => {
      const p = findZaiPicker();
      if (p && matchesQuery(getPickerModelText(p), s.modelQuery)) return true;
      const again = getZaiMenuItems().find((it) => matchesModelItem(it, s.modelQuery));
      return Boolean(again && getSelectedState(again) === true);
    }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    if (isCancelled()) {
      await closeOverlay();
      return cancelledResult(token);
    }
    if (!confirmed) {
      await closeOverlay();
      return report(false, 'Z.ai did not confirm the model change', {}, token);
    }
    await closeOverlay();
    return report(true, `Model applied: ${targetName}`, {}, token);
  }

  // ---------------------------------------------------------------------------
  // DeepSeek: mode radios (instant/expert/vision) + DeepThink toggle
  // ---------------------------------------------------------------------------

  function deepSeekModeOf(text) {
    const t = normalize(text).toLowerCase();
    if (!t) return null;
    if (/vision|imagen|imagenes|识图/.test(t)) return 'vision';
    if (/expert|experto|\br1\b|深度|专家/.test(t)) return 'expert';
    if (/instant|default|fast|rápido|rapido|快速/.test(t)) return 'instant';
    return null;
  }

  function getDeepSeekRadios() {
    const radios = Array.from(document.querySelectorAll(
      'div[role="radio"], [role="menuitemradio"], [role="radio"]'
    )).filter(isVisible);
    const leaves = radios.filter((item) => !radios.some((other) => other !== item && other.contains(item)));
    const inMenu = leaves.filter((item) => item.closest('[role="menu"], [role="listbox"]'));
    return inMenu.length ? inMenu : leaves;
  }

  function findDeepSeekTrigger() {
    const cands = Array.from(document.querySelectorAll('button, [role="button"], [aria-haspopup="menu"]'))
      .filter(isVisible)
      .filter((el) => {
        const t = normalize(`${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`);
        if (!t) return false;
        if (/deep\s*think|深度思考|search|búsqueda|buscar|send|enviar/i.test(t)) return false;
        return /deepseek|instant|expert|vision|model|modelo|快速|专家|识图/i.test(t) ||
          el.getAttribute('aria-haspopup') === 'menu';
      });
    return cands.length === 1 ? cands[0] : null;
  }

  function pickDeepSeekOption(radios, query) {
    const targetMode = deepSeekModeOf(query);
    const byText = radios.find((r) => matchesModelItem(r, query));
    if (byText) return byText;
    if (!targetMode) return null;
    const byMode = radios.find((r) => deepSeekModeOf(getItemText(r)) === targetMode);
    if (byMode) return byMode;
    const recognized = radios.map((r) => deepSeekModeOf(getItemText(r))).filter(Boolean);
    // Positional mapping only if the menu has all 3 options and none uses
    // vocabulario conocido (interfaz en otro idioma).
    if (radios.length !== 3 || recognized.length) return null;
    const index = DEEPSEEK_ORDER.indexOf(targetMode);
    return index >= 0 ? radios[index] || null : null;
  }

  function getDeepSeekThinkToggle() {
    const toggles = Array.from(document.querySelectorAll('.ds-toggle-button')).filter(isVisible);
    return toggles.find((t) =>
      /deep\s*think|深度思考|pensamiento/i.test(`${normalize(t.textContent)} ${t.getAttribute('aria-label') || ''}`)
    ) || null;
  }

  function isDeepSeekToggleOn(toggle) {
    return toggle.classList.contains('ds-toggle-button--selected') ||
      getSelectedState(toggle) === true;
  }

  async function runDeepSeekFlow(s, token, isCancelled) {
    let radios = getDeepSeekRadios();
    let trigger = null;
    if (radios.length < 2) {
      trigger = await waitFor(findDeepSeekTrigger, READY_TIMEOUT_MS, 300, isCancelled);
      if (token !== runToken) return { ok: false, cancelled: true, message: 'Cancelled' };
      if (cancelledByUser) return cancelledResult(token);
      if (!trigger) {
        return report(false, 'DeepSeek model selector not found', { unavailable: true }, token);
      }
      clickElement(trigger);
      radios = await waitFor(() => {
        const list = getDeepSeekRadios();
        return list.length >= 2 ? list : null;
      }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
    }
    if (isCancelled()) {
      await closeOverlay();
      return cancelledResult(token);
    }
    if (!radios || radios.length < 2) {
      await closeOverlay();
      return report(false, 'DeepSeek model selector did not open', { unavailable: true }, token);
    }
    const target = pickDeepSeekOption(radios, s.modelQuery);
    if (!target) {
      await closeOverlay();
      return report(false, `Could not find "${s.modelQuery}" in DeepSeek`, { unavailable: true }, token);
    }
    if (isItemLocked(target)) {
      await closeOverlay();
      return report(false, `"${getItemLabelText(target).slice(0, 40)}" is not available for your account`,
        { unavailable: true }, token);
    }
    const targetName = getItemLabelText(target).slice(0, 60);
    let changed = false;
    if (getSelectedState(target) !== true) {
      clickElement(target);
      changed = true;
      let confirmed = await waitFor(() => getSelectedState(target) === true, 2000, POLL_MS, isCancelled);
      if (!confirmed && !isVisible(target)) {
        const opener = trigger && isVisible(trigger) ? trigger : findDeepSeekTrigger();
        if (opener) clickElement(opener);
        const reopened = await waitFor(() => {
          const list = getDeepSeekRadios();
          return list.length >= 2 ? list : null;
        }, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
        const again = reopened ? pickDeepSeekOption(reopened, s.modelQuery) : null;
        confirmed = Boolean(again && getSelectedState(again) === true);
      }
      if (isCancelled()) {
        await closeOverlay();
        return cancelledResult(token);
      }
      if (!confirmed) {
        await closeOverlay();
        return report(false, 'DeepSeek did not confirm the model change', {}, token);
      }
    }
    await closeOverlay();
    if (s.thinking === 'off') {
      return report(true, `Model applied: ${targetName}`, { already: !changed }, token);
    }
    const toggle = await waitFor(getDeepSeekThinkToggle, 1500, POLL_MS, isCancelled);
    if (isCancelled()) return cancelledResult(token);
    if (!toggle) {
      return report(true, `Model applied: ${targetName} (no thinking option)`,
        { noLevels: true }, token);
    }
    if (isItemLocked(toggle)) {
      return report(false, 'DeepThink is not available for your account', { partial: true, unavailable: true }, token);
    }
    const want = s.thinking !== 'low';
    if (isDeepSeekToggleOn(toggle) !== want) {
      clickElement(toggle);
      const okToggle = await waitFor(() => isDeepSeekToggleOn(toggle) === want, STEP_TIMEOUT_MS, POLL_MS, isCancelled);
      if (isCancelled()) return cancelledResult(token);
      if (!okToggle) {
        return report(false, 'DeepSeek did not confirm DeepThink', { partial: true }, token);
      }
    }
    return report(true, `Applied: ${targetName} · thinking ${s.thinking}`, {}, token);
  }

  // ---------------------------------------------------------------------------
  // Dispatcher / lifecycle
  // ---------------------------------------------------------------------------

  async function applyGeminiOnce(options = {}) {
    const token = ++runToken;
    const targetSettings = { ...settings };
    if (!targetSettings.enabled && !options.manual) {
      return { ok: false, skipped: true, message: 'Extension disabled' };
    }
    if (options.manual) cancelledByUser = false;
    const isCancelled = () => token !== runToken || cancelledByUser;
    applyingToken = token;
    try {
      const picker = await waitFor(findGeminiPicker, options.manual ? 4000 : READY_TIMEOUT_MS, 300, isCancelled);
      if (token !== runToken) return { ok: false, cancelled: true, message: 'Cancelled' };
      if (cancelledByUser) return cancelledResult(token);
      if (!picker) {
        return report(false, 'Gemini model selector not found', {}, token);
      }
      if (isGeminiApplied(picker, targetSettings)) {
        return report(true, `Already on ${targetSettings.modelQuery}` +
          (targetSettings.thinking === 'off' ? '' : ` (${targetSettings.thinking})`), { already: true }, token);
      }
      const result = await performGeminiSwitch(targetSettings, token);
      if (result.ok && options.armWatch) {
        recoveries = 0;
        startResetWatch();
      }
      return result;
    } catch (error) {
      await closeGeminiMenu().catch(() => {});
      if (token === runToken) {
        return report(false, `Error: ${error?.message || error}`, {}, token);
      }
      return { ok: false, cancelled: true, message: 'Cancelled' };
    } finally {
      if (applyingToken === token) applyingToken = null;
    }
  }

  async function applyOtherOnce(options = {}) {
    const token = ++runToken;
    const targetSettings = { ...settings };
    if (!targetSettings.enabled && !options.manual) {
      return { ok: false, skipped: true, message: 'Extension disabled' };
    }
    if (options.manual) cancelledByUser = false;
    const isCancelled = () => token !== runToken || cancelledByUser;
    applyingToken = token;
    try {
      if (SITE_ID === 'claude') return await runClaudeFlow(targetSettings, token, isCancelled);
      if (SITE_ID === 'chatgpt') return await runChatGptFlow(targetSettings, token, isCancelled);
      if (SITE_ID === 'deepseek') return await runDeepSeekFlow(targetSettings, token, isCancelled);
      if (SITE_ID === 'zai') return await runZaiFlow(targetSettings, token, isCancelled);
      return report(false, 'Unsupported site', {}, token);
    } catch (error) {
      await closeOverlay().catch(() => {});
      if (token === runToken) {
        return report(false, `Error: ${error?.message || error}`, {}, token);
      }
      return { ok: false, cancelled: true, message: 'Cancelled' };
    } finally {
      if (applyingToken === token) applyingToken = null;
    }
  }

  function applyOnce(options = {}) {
    return SITE_ID === 'gemini' ? applyGeminiOnce(options) : applyOtherOnce(options);
  }

  function stopResetWatch() {
    watchActive = false;
    if (watchTimer) clearInterval(watchTimer);
    watchTimer = null;
    watchObserver?.disconnect();
    watchObserver = null;
  }

  function startResetWatch() {
    stopResetWatch();
    watchActive = true;
    const deadline = Date.now() + RECOVERY_WINDOW_MS;
    let scheduled = null;

    const check = () => {
      if (!watchActive || Date.now() > deadline || recoveries >= MAX_RECOVERIES) {
        stopResetWatch();
        return;
      }
      if (document.hidden || cancelledByUser || applyingToken !== null) return;
      const picker = findGeminiPicker();
      if (!picker || !isControlEnabled(picker)) return;
      if (picker.getAttribute('aria-expanded') === 'true' || getVisibleGeminiMenus().length) return;
      if (isGeminiApplied(picker, settings)) {
        if (scheduled) clearTimeout(scheduled);
        scheduled = null;
        return;
      }
      if (scheduled) return;
      scheduled = setTimeout(async () => {
        scheduled = null;
        if (!watchActive || Date.now() > deadline || document.hidden || cancelledByUser || applyingToken !== null) return;
        recoveries += 1;
        const token = ++runToken;
        applyingToken = token;
        try {
          await performGeminiSwitch({ ...settings }, token);
        } catch {
          // If recovery fails, keep trying until the window runs out.
        } finally {
          if (applyingToken === token) applyingToken = null;
        }
      }, 350);
    };

    watchObserver = new MutationObserver(check);
    watchObserver.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['aria-label', 'class', 'aria-checked']
    });
    watchTimer = setInterval(check, 400);
  }

  function onUserActivity(event) {
    if (!event.isTrusted) return;
    if (applyingToken === null && !watchActive) return;
    if (event.type === 'pointerdown') {
      const editor = getEditor();
      if (editor && (event.target === editor || editor.contains(event.target))) return;
    }
    cancelledByUser = true;
  }

  // ---------------------------------------------------------------------------
  // Multi-site configuration
  // ---------------------------------------------------------------------------

  function sanitizeSiteSettings(siteDef, raw) {
    const r = raw || {};
    const enabled = r.enabled !== false;
    const modelQuery = normalize(r.modelQuery).slice(0, 60) || siteDef.defaults.modelQuery;
    const thinking = ['high', 'medium', 'low', 'off'].includes(r.thinking)
      ? r.thinking
      : siteDef.defaults.thinking;
    return { enabled, modelQuery, thinking };
  }

  async function refreshSettings() {
    try {
      const stored = await chrome.storage.local.get({
        sites: null, enabled: undefined, modelQuery: undefined, thinking: undefined
      });
      const allSites = {};
      for (const [id, def] of Object.entries(SITES)) {
        allSites[id] = sanitizeSiteSettings(def, stored.sites?.[id]);
      }
      if (!stored.sites && (stored.enabled !== undefined || stored.modelQuery !== undefined || stored.thinking !== undefined)) {
        allSites.gemini = sanitizeSiteSettings(SITES.gemini, {
          enabled: stored.enabled, modelQuery: stored.modelQuery, thinking: stored.thinking
        });
      }
      settings = allSites[SITE_ID];
    } catch {
      settings = sanitizeSiteSettings(SITE, null);
    }
  }

  document.addEventListener('pointerdown', onUserActivity, true);
  document.addEventListener('keydown', onUserActivity, true);
  document.addEventListener('input', onUserActivity, true);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'AI_APPLY_NOW') {
      cancelledByUser = false;
      stopResetWatch();
      refreshSettings()
        .then(() => applyOnce({ manual: true, armWatch: false }))
        .then(sendResponse);
      return true;
    }
    if (message?.type === 'AI_GET_STATE') {
      if (SITE_ID === 'gemini') {
        const picker = findGeminiPicker();
        sendResponse({
          siteId: SITE_ID,
          settings,
          pickerFound: Boolean(picker),
          appliedNow: picker ? isGeminiApplied(picker, settings) : false
        });
      } else {
        sendResponse({
          siteId: SITE_ID,
          settings,
          pickerFound: true,
          appliedNow: false
        });
      }
      return false;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (!changes.sites && !changes.enabled && !changes.modelQuery && !changes.thinking) return;
    const previous = JSON.stringify(settings);
    refreshSettings().then(() => {
      if (JSON.stringify(settings) === previous) return;
      if (!settings.enabled) {
        runToken += 1;
        cancelledByUser = true;
        stopResetWatch();
        return;
      }
      stopResetWatch();
      cancelledByUser = false;
      recoveries = 0;
      applyOnce({ manual: true, armWatch: SITE_ID === 'gemini' });
    });
  });

  (async () => {
    await refreshSettings();
    if (settings.enabled) applyOnce({ armWatch: SITE_ID === 'gemini' });
  })();
})();
