<p align="center">
  <img src="assets/banner.png" alt="AI Model Autopilot: One extension. Every AI chat. Your model, automatically." width="100%">
</p>

# AI Model Autopilot

Chrome extension (Manifest V3) that automatically selects your preferred model (and reasoning level, when available) whenever you open an AI chat. Built for Gemini 4 Neon with high thinking, it supports five sites in one extension: **Gemini, ChatGPT, Claude, DeepSeek, and Z.ai**.

## What it does

- **Gemini** (`gemini.google.com`): selects `neon` (matches "Gemini 4 Neon" / the "4 Neon" model code) with **High** thinking level.
- **ChatGPT** (`chatgpt.com`): selects the **`pro`** option from the unified intelligence picker.
- **Claude** (`claude.ai`): selects **`opus`** and enables **Adaptive thinking**.
- **DeepSeek** (`chat.deepseek.com`): selects **`expert`** mode and enables **DeepThink**.
- **Z.ai** (`chat.z.ai`): selects **`GLM-5.4`** (verified against the public site; locked options are detected and skipped).

Common rules:

- If the requested model is missing from the menu or locked / unavailable on your account, **nothing changes** and the popup explains why.
- If it is already applied, nothing is touched (the menu is not opened).
- If you interact with the page while it waits or applies, the run is cancelled so it does not fight your input.
- On Gemini it keeps a short watchdog: if the page resets the model right after opening, it applies it again.

## Installation

1. Download and unzip the ZIP into a permanent folder (do not delete it afterward).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Reload any already-open tabs for the supported sites.

## Usage

The popup (extension icon) provides:

- **Site** selector (detects the active tab's site when opened).
- **Enable/disable** toggle per site.
- **Model**: text to match in the menu (defaults above).
- **Thinking level** (Gemini, Claude, DeepSeek): High / Medium / Low / Leave untouched.
- **Apply now** on the active tab.
- Status of the last attempt for that site.

Preferences are stored in `chrome.storage.local`; when a supported site opens, the content script decides what to do without requesting extra permissions.

## Robustness details

- **No false positives from descriptions**: model matching only considers model-name-like candidates (not a long description that merely mentions "Neon"). Real Gemini menu items with a descriptive title and a secondary model code such as "4 Neon" are supported.
- **No silent level changes**: if High is missing on Gemini, it does not fall back to Medium; it reports a partial/failed application.
- **Locked options**: detects `disabled`, `aria-disabled`, icon/`data-mat-icon-name` locks, "Upgrade" buttons, and `upsell_` suffixes.
- **Real confirmation**: every flow verifies in the DOM/picker that the model was actually selected before reporting ok; if the menu closes without changing the value, it reopens and checks the real state.
- **Strict DeepSeek**: without visible DeepThink it does not touch another toggle (Search); without the requested option it does not fall back to a positional index unless the menu has exactly three options with unknown labels.
- **Cancellation**: disabling the extension or using the page during the wait/apply increments a run token and cancels the in-flight flow.

## Structure

```
manifest.json        Permissions and content script for the 5 hosts
content.js           Site detection + one flow per provider + Gemini watchdog
popup.html/js/css    Multi-site configuration and status
icons/               16/48/128 icons
assets/banner.png    README banner (generated with Codex image_gen)
tests/               DOM mocks and end-to-end Playwright verifier
```

## Tests

```bash
python3 tests/verify_extension.py
```

Loads the real extension in Chromium via Playwright and runs **58 checks** against mocks for all five sites: nested/inline flows, localized Spanish/Japanese menu labels, real Gemini descriptive-title + "4 Neon" code markup, descriptions that mention another model, missing levels, locks without `aria-disabled`, cancellation on disable/interaction, recovery after a late reset, manual **Apply now**, saving from the popup, per-site locks, false confirmations on Claude, and DeepSeek without positional fallback.

## Known limitations

- Selectors depend on each provider's DOM and may change when they update their UI; therefore every detection failure is a no-op and remains visible in the popup.
- Claude and ChatGPT selectors are based on OpenCLI web adapters (December 2026) and tested against faithful mocks; Z.ai was verified against the public `chat.z.ai`.
- Does not apply to AI chats outside the five supported sites.
