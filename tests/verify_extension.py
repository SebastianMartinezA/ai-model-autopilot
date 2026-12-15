"""Verificacion end-to-end de AI Model Autopilot.

Carga la extension real en Chromium (persistent context), sirve mocks del DOM
de Gemini, Claude, ChatGPT, DeepSeek y Z.ai mediante route(), y comprueba los
flujos de auto-seleccion, disponibilidad, bloqueos, cancelacion y popup.
"""

import copy
import hashlib
import json
import shutil
import sys
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

EXT_DIR = Path("/opt/data/gemini-neon-auto")
MOCK_GEMINI = (EXT_DIR / "tests" / "mock_gemini.html").read_text(encoding="utf-8")
MOCK_CLAUDE = (EXT_DIR / "tests" / "mock_claude.html").read_text(encoding="utf-8")
MOCK_CHATGPT = (EXT_DIR / "tests" / "mock_chatgpt.html").read_text(encoding="utf-8")
MOCK_ZAI = (EXT_DIR / "tests" / "mock_zai.html").read_text(encoding="utf-8")
MOCK_DEEPSEEK = (EXT_DIR / "tests" / "mock_deepseek.html").read_text(encoding="utf-8")

DEFAULT_SITES = {
    "gemini": {"enabled": True, "modelQuery": "neon", "thinking": "high"},
    "chatgpt": {"enabled": True, "modelQuery": "pro", "thinking": "off"},
    "claude": {"enabled": True, "modelQuery": "opus", "thinking": "high"},
    "deepseek": {"enabled": True, "modelQuery": "expert", "thinking": "high"},
    "zai": {"enabled": True, "modelQuery": "GLM-5.4", "thinking": "off"},
}


def extension_id(path: Path) -> str:
    digest = hashlib.sha256(str(path).encode()).hexdigest()[:32]
    return "".join(chr(ord("a") + int(ch, 16)) for ch in digest)


def build_mock(template: str, config: dict) -> str:
    cfg = {
        "initialModel": "4 hydrogen",
        "initialLevel": "low",
        "nested": True,
        "models": [
            {"id": "auto", "label": "Auto"},
            {"id": "4 hydrogen", "label": "4 Hydrogen", "description": "Everyday help"},
            {"id": "4 argon", "label": "4 Argon", "description": "Advanced reasoning"},
            {"id": "4 neon", "label": "4 Neon", "description": "High performance coding"},
            {"id": "4 carbon", "label": "4 Carbon", "description": "Advanced reasoning"},
        ],
        "targetModel": "4 neon",
    }
    cfg.update(config)
    return template.replace("/*CONFIG*/", json.dumps(cfg))


def open_mock(context, url: str, pattern: str, template: str, config: dict):
    page = context.new_page()
    html = build_mock(template, config)
    page.route(pattern, lambda route: route.fulfill(
        status=200, content_type="text/html; charset=utf-8", body=html
    ))
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url, wait_until="load")
    return page, errors


def state(page):
    return page.evaluate("() => window.mockState")


def wait_state(page, expr, arg=None, timeout=12):
    page.wait_for_function(expr, arg=arg, timeout=timeout * 1000)


def wait_for_model(page, model, level, timeout=12):
    wait_state(
        page,
        "([model, level]) => window.mockState && window.mockState.model === model && window.mockState.level === level",
        arg=[model, level],
        timeout=timeout,
    )


def clear_result(popup, site):
    popup.evaluate("(k) => chrome.storage.local.remove(k)", f"result_{site}")


def get_result(popup, site):
    return popup.evaluate(
        "(k) => chrome.storage.local.get(k).then(v => v[k] || null)", f"result_{site}"
    )


def wait_for_result(popup, site, predicate, timeout=10):
    deadline = time.time() + timeout
    res = None
    while time.time() < deadline:
        res = get_result(popup, site)
        if res and predicate(res):
            return res
        time.sleep(0.15)
    return res


def set_sites(popup, **overrides):
    sites = copy.deepcopy(DEFAULT_SITES)
    for site, values in overrides.items():
        sites[site].update(values)
    popup.evaluate("(sites) => chrome.storage.local.set({ sites })", sites)


def main():
    ext_id = extension_id(EXT_DIR)
    profile = tempfile.mkdtemp(prefix="ama-profile-")
    failures = []
    report = []

    def check(name, condition, detail=""):
        status = "PASS" if condition else "FAIL"
        report.append(f"{status} {name}" + (f" :: {detail}" if detail and not condition else ""))
        if not condition:
            failures.append(name)

    try:
        with sync_playwright() as p:
            context = p.chromium.launch_persistent_context(
                profile,
                headless=True,
                channel="chromium",
                args=[
                    f"--disable-extensions-except={EXT_DIR}",
                    f"--load-extension={EXT_DIR}",
                ],
                viewport={"width": 1000, "height": 800},
            )
            try:
                # --- Popup & storage defaults ---
                popup = context.new_page()
                popup.goto(f"chrome-extension://{ext_id}/popup.html", wait_until="load")
                popup.wait_for_selector("#enabled", state="attached")
                popup.wait_for_timeout(300)
                check("popup carga", popup.locator("h1").inner_text().strip() == "AI Model Autopilot")
                check("popup sitio default Gemini",
                      popup.locator("#siteSelect").input_value() == "gemini")
                check("popup defaults gemini",
                      popup.locator("#enabled").is_checked()
                      and popup.locator("#modelQuery").input_value() == "neon"
                      and popup.locator("#thinking").input_value() == "high")
                stored = popup.evaluate("() => chrome.storage.local.get({ sites: null })")
                check("storage migra a formato sites",
                      bool(stored.get("sites") and stored["sites"].get("gemini", {}).get("modelQuery") == "neon"),
                      str(stored))

                # --- Popup: selector de sitio ---
                popup.select_option("#siteSelect", "chatgpt")
                popup.wait_for_timeout(150)
                check("popup chatgpt oculta pensamiento y usa pro",
                      popup.locator("#modelQuery").input_value() == "pro"
                      and not popup.locator("#thinkingField").is_visible())
                popup.select_option("#siteSelect", "claude")
                popup.wait_for_timeout(150)
                check("popup claude usa opus + pensamiento",
                      popup.locator("#modelQuery").input_value() == "opus"
                      and popup.locator("#thinkingField").is_visible()
                      and popup.locator("#thinking").input_value() == "high")
                popup.select_option("#siteSelect", "gemini")
                popup.wait_for_timeout(150)

                # --- 1. Gemini nested flow ---
                set_sites(popup)
                clear_result(popup, "gemini")
                page, errors = open_mock(context, "https://gemini.google.com/app",
                                         "https://gemini.google.com/**", MOCK_GEMINI, {"nested": True})
                wait_for_model(page, "4 neon", "high")
                st = state(page)
                check("gemini nested aplica Neon High", st["model"] == "4 neon" and st["level"] == "high", str(st))
                check("gemini nested cierra menu", page.locator('[role="menu"]').count() == 0)
                res = wait_for_result(popup, "gemini", lambda r: bool(r.get("ok")))
                check("gemini nested status ok", bool(res and res.get("ok")), str(res))
                check("gemini nested sin errores JS", not errors, str(errors))
                page.close()

                # --- 2. Gemini inline + Spanish labels ---
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": False, "levelLabels": ["Bajo", "Medio", "Alto"],
                     "initialModel": "4 argon", "initialLevel": "medium"},
                )
                wait_for_model(page, "4 neon", "high")
                st = state(page)
                check("gemini inline es Neon High", st["model"] == "4 neon" and st["level"] == "high", str(st))
                badge = page.locator(".picker-secondary-text").inner_text().strip()
                check("gemini inline es badge Alto", badge == "Alto", badge)
                check("gemini inline sin errores JS", not errors, str(errors))
                page.close()

                # --- 3. Gemini etiquetas desconocidas (japones, por posicion) ---
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "levelLabels": ["低", "中", "高"], "initialModel": "4 hydrogen"},
                )
                wait_for_model(page, "4 neon", "high")
                st = state(page)
                check("gemini jp por posicion Neon High",
                      st["model"] == "4 neon" and st["level"] == "high", str(st))
                check("gemini jp sin errores JS", not errors, str(errors))
                page.close()

                # --- 4. Gemini: descripcion de otro modelo menciona Neon ---
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "models": [
                        {"id": "4 hydrogen", "label": "4 Hydrogen", "description": "Everyday help"},
                        {"id": "4 carbon", "label": "4 Carbon",
                         "description": "Try Neon instead"},
                        {"id": "4 neon", "label": "4 Neon", "description": "High performance coding"},
                    ]},
                )
                wait_for_model(page, "4 neon", "high")
                st = state(page)
                check("gemini no confunde descripcion con modelo",
                      st["model"] == "4 neon" and "4 carbon" not in st["clicks"], str(st))
                page.close()

                # --- 5. Gemini: faltan niveles (solo Low/Medium) ---
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "levels": ["low", "medium"], "levelLabels": ["Low", "Medium"],
                     "initialModel": "4 hydrogen"},
                )
                res = wait_for_result(popup, "gemini", lambda r: r.get("ok") is False and r.get("partial"))
                page.wait_for_timeout(800)
                st = state(page)
                check("gemini sin High no elige Medium",
                      st["level"] != "medium" and "level:medium" not in st["clicks"], str(st))
                check("gemini sin High reporta parcial fallido",
                      bool(res and res.get("ok") is False and res.get("partial")), str(res))
                check("gemini sin High cierra menu", page.locator('[role="menu"]').count() == 0)
                page.close()

                # --- 6. Gemini: Neon bloqueado solo por icono candado ---
                set_sites(popup)
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "models": [
                        {"id": "4 hydrogen", "label": "4 Hydrogen"},
                        {"id": "4 neon", "label": "4 Neon", "lockedIconOnly": True},
                    ]},
                )
                res = wait_for_result(popup, "gemini", lambda r: r.get("ok") is False and r.get("unavailable"))
                page.wait_for_timeout(500)
                st = state(page)
                check("gemini candado sin aria-disabled no clickea",
                      st["model"] == "4 hydrogen" and "4 neon" not in st["clicks"], str(st))
                check("gemini candado sin aria-disabled reporta no disponible",
                      bool(res and not res.get("ok") and res.get("unavailable")), str(res))
                page.close()

                # --- 7. Gemini: espera inicial cancelada al desactivar ---
                set_sites(popup)
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "pickerDelayMs": 1800},
                )
                page.wait_for_timeout(400)
                set_sites(popup, gemini={"enabled": False})
                page.wait_for_timeout(2600)
                st = state(page)
                check("gemini desactivar durante espera cancela",
                      st["pickerReady"] and st["menuOpens"] == 0 and st["model"] == "4 hydrogen", str(st))
                page.close()
                set_sites(popup)

                # --- 8. Gemini: interaccion del usuario cancela espera inicial ---
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "pickerDelayMs": 1800},
                )
                page.wait_for_timeout(400)
                page.mouse.click(5, 5)
                page.wait_for_timeout(2600)
                st = state(page)
                check("gemini interaccion cancela espera",
                      st["pickerReady"] and st["menuOpens"] == 0, str(st))
                page.close()

                # --- 9. Gemini: click en el editor NO cancela ---
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "pickerDelayMs": 1200},
                )
                page.wait_for_timeout(250)
                page.locator("#editor").click()
                wait_for_model(page, "4 neon", "high", timeout=8)
                st = state(page)
                check("gemini click en editor no cancela",
                      st["model"] == "4 neon" and st["level"] == "high", str(st))
                page.close()

                # --- 10. Gemini: reset tardio ---
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "lateResetMs": 1500},
                )
                wait_for_model(page, "4 neon", "high")
                wait_for_model(page, "4 hydrogen", "low", timeout=4)
                wait_for_model(page, "4 neon", "high", timeout=8)
                st = state(page)
                check("gemini reset tardio se recupera",
                      st["model"] == "4 neon" and st["level"] == "high", str(st))
                check("gemini reset tardio sin errores JS", not errors, str(errors))
                page.close()

                # --- 11. Toggle off en popup + apply manual ---
                popup.bring_to_front()
                popup.select_option("#siteSelect", "gemini")
                popup.wait_for_timeout(150)
                popup.locator(".switch").click()
                popup.wait_for_timeout(200)
                stored = popup.evaluate("() => chrome.storage.local.get({ sites: null })")
                check("toggle popup guarda gemini enabled=false",
                      stored["sites"]["gemini"]["enabled"] is False, str(stored))
                clear_result(popup, "gemini")
                page, errors = open_mock(context, "https://gemini.google.com/app",
                                         "https://gemini.google.com/**", MOCK_GEMINI, {"nested": True})
                time.sleep(2)
                st = state(page)
                check("desactivada no toca nada",
                      st["model"] == "4 hydrogen" and st["menuOpens"] == 0, str(st))
                manual = popup.evaluate("""() => new Promise((resolve) => {
                    chrome.tabs.query({ url: 'https://gemini.google.com/*' }, (tabs) => {
                        if (!tabs.length) return resolve({ ok: false, message: 'sin tab' });
                        chrome.tabs.sendMessage(tabs[tabs.length - 1].id, { type: 'AI_APPLY_NOW' }, resolve);
                    });
                })""")
                check("manual apply responde ok", bool(manual and manual.get("ok")), str(manual))
                wait_for_model(page, "4 neon", "high")
                page.close()

                # --- 12. Settings desde popup ---
                popup.bring_to_front()
                popup.select_option("#siteSelect", "gemini")
                popup.locator(".switch").click()
                popup.fill("#modelQuery", "argon")
                popup.locator("#modelQuery").dispatch_event("change")
                popup.select_option("#thinking", "medium")
                popup.locator("#thinking").dispatch_event("change")
                popup.wait_for_timeout(200)
                stored = popup.evaluate("() => chrome.storage.local.get({ sites: null })")
                g = stored["sites"]["gemini"]
                check("popup guarda argon/medium",
                      g["enabled"] is True and g["modelQuery"] == "argon" and g["thinking"] == "medium",
                      str(g))
                clear_result(popup, "gemini")
                page, errors = open_mock(
                    context, "https://gemini.google.com/app", "https://gemini.google.com/**", MOCK_GEMINI,
                    {"nested": True, "levelLabels": ["Bajo", "Medio", "Alto"]},
                )
                wait_for_model(page, "4 argon", "medium")
                st = state(page)
                check("settings nuevas aplican Argon Medium",
                      st["model"] == "4 argon" and st["level"] == "medium", str(st))
                page.close()

                # --- 13. Claude ---
                set_sites(popup)
                clear_result(popup, "claude")
                page, errors = open_mock(
                    context, "https://claude.ai/new", "https://claude.ai/**", MOCK_CLAUDE,
                    {"initialModel": "sonnet", "initialThinking": False},
                )
                wait_state(page, "() => window.mockState.model === 'opus' && window.mockState.thinking === true")
                st = state(page)
                res = wait_for_result(popup, "claude", lambda r: bool(r.get("ok")))
                check("claude aplica opus + adaptive thinking",
                      "thinking-toggle" in st["clicks"] and res and res.get("ok"), str(res))
                check("claude cierra menu", page.locator('[role="menu"]').count() == 0)
                check("claude sin errores JS", not errors, str(errors))
                page.close()

                clear_result(popup, "claude")
                page, errors = open_mock(
                    context, "https://claude.ai/new", "https://claude.ai/**", MOCK_CLAUDE,
                    {"initialModel": "sonnet", "initialThinking": False, "lockModel": "opus"},
                )
                res = wait_for_result(popup, "claude", lambda r: r.get("ok") is False and r.get("unavailable"))
                page.wait_for_timeout(400)
                st = state(page)
                check("claude opus bloqueado no clickea",
                      st["model"] == "sonnet" and "locked:opus" not in st["clicks"]
                      and "model:opus" not in st["clicks"], str(st))
                check("claude opus bloqueado reporta no disponible",
                      bool(res and not res.get("ok") and res.get("unavailable")), str(res))
                page.close()

                clear_result(popup, "claude")
                page, errors = open_mock(
                    context, "https://claude.ai/new", "https://claude.ai/**", MOCK_CLAUDE,
                    {"initialModel": "sonnet", "initialThinking": False, "refuseModel": "opus"},
                )
                res = wait_for_result(popup, "claude", lambda r: r.get("ok") is False and "no confirmó" in str(r.get("message")))
                page.wait_for_timeout(400)
                st = state(page)
                check("claude modelo que no cambia no reporta ok",
                      bool(res and not res.get("ok")) and st["model"] == "sonnet", str(res))
                page.close()

                clear_result(popup, "claude")
                page, errors = open_mock(
                    context, "https://claude.ai/new", "https://claude.ai/**", MOCK_CLAUDE,
                    {"initialModel": "opus", "initialThinking": False, "refuseThinking": True},
                )
                res = wait_for_result(popup, "claude", lambda r: r.get("ok") is False and r.get("partial"))
                page.wait_for_timeout(400)
                st = state(page)
                check("claude thinking que no cambia no reporta ok",
                      bool(res and not res.get("ok")) and st["thinking"] is False, str(res))
                page.close()

                # --- 14. ChatGPT ---
                clear_result(popup, "chatgpt")
                page, errors = open_mock(
                    context, "https://chatgpt.com/", "https://chatgpt.com/**", MOCK_CHATGPT,
                    {"initialModel": "balanced"},
                )
                wait_state(page, "() => window.mockState.model === 'pro'")
                res = wait_for_result(popup, "chatgpt", lambda r: bool(r.get("ok")))
                check("chatgpt aplica pro", res and res.get("ok"), str(res))
                check("chatgpt cierra menu", page.locator('[role="menu"]').count() == 0)
                check("chatgpt sin errores JS", not errors, str(errors))
                page.close()

                clear_result(popup, "chatgpt")
                page, errors = open_mock(
                    context, "https://chatgpt.com/", "https://chatgpt.com/**", MOCK_CHATGPT,
                    {"initialModel": "balanced", "lockModel": "pro"},
                )
                res = wait_for_result(popup, "chatgpt", lambda r: r.get("ok") is False and r.get("unavailable"))
                page.wait_for_timeout(400)
                st = state(page)
                check("chatgpt pro bloqueado no clickea",
                      st["model"] == "balanced" and "pro" not in st["clicks"], str(st))
                check("chatgpt pro bloqueado reporta no disponible",
                      bool(res and not res.get("ok") and res.get("unavailable")), str(res))
                page.close()

                # --- 15. Z.ai ---
                clear_result(popup, "zai")
                page, errors = open_mock(
                    context, "https://chat.z.ai/", "https://chat.z.ai/**", MOCK_ZAI,
                    {"initialModel": "x-preview-l"},
                )
                wait_state(page, "() => window.mockState.model === 'glm-5.4'")
                res = wait_for_result(popup, "zai", lambda r: bool(r.get("ok")))
                check("zai aplica GLM-5.4", res and res.get("ok"), str(res))
                check("zai cierra menu", page.locator('[role="menu"]').count() == 0)
                check("zai sin errores JS", not errors, str(errors))
                page.close()

                clear_result(popup, "zai")
                page, errors = open_mock(
                    context, "https://chat.z.ai/", "https://chat.z.ai/**", MOCK_ZAI,
                    {"initialModel": "x-preview-l", "lockModel": "glm-5.4"},
                )
                res = wait_for_result(popup, "zai", lambda r: r.get("ok") is False and r.get("unavailable"))
                page.wait_for_timeout(400)
                st = state(page)
                check("zai bloqueado no clickea",
                      st["model"] == "x-preview-l" and "glm-5.4" not in st["clicks"], str(st))
                check("zai bloqueado reporta no disponible",
                      bool(res and not res.get("ok") and res.get("unavailable")), str(res))
                page.close()

                # --- 16. DeepSeek ---
                clear_result(popup, "deepseek")
                page, errors = open_mock(
                    context, "https://chat.deepseek.com/", "https://chat.deepseek.com/**", MOCK_DEEPSEEK,
                    {"initialModel": "instant", "initialThinking": False},
                )
                wait_state(page, "() => window.mockState.model === 'expert' && window.mockState.thinking === true")
                res = wait_for_result(popup, "deepseek", lambda r: bool(r.get("ok")))
                st = state(page)
                check("deepseek aplica expert + DeepThink",
                      st["thinking"] is True and res and res.get("ok"), str(res))
                check("deepseek cierra menu", page.locator('[role="menu"]').count() == 0)
                check("deepseek sin errores JS", not errors, str(errors))
                page.close()

                clear_result(popup, "deepseek")
                page, errors = open_mock(
                    context, "https://chat.deepseek.com/", "https://chat.deepseek.com/**", MOCK_DEEPSEEK,
                    {"initialModel": "instant", "initialThinking": False, "hideMode": "expert"},
                )
                res = wait_for_result(popup, "deepseek", lambda r: r.get("ok") is False and r.get("unavailable"))
                page.wait_for_timeout(400)
                st = state(page)
                check("deepseek sin Expert no elige Vision por posicion",
                      st["model"] == "instant" and "vision" not in st["clicks"]
                      and bool(res and res.get("unavailable")), str(res))
                page.close()

                clear_result(popup, "deepseek")
                page, errors = open_mock(
                    context, "https://chat.deepseek.com/", "https://chat.deepseek.com/**", MOCK_DEEPSEEK,
                    {"initialModel": "expert", "initialThinking": False,
                     "hideThink": True, "searchToggle": True},
                )
                res = wait_for_result(popup, "deepseek", lambda r: bool(r.get("ok")))
                page.wait_for_timeout(300)
                st = state(page)
                check("deepseek sin DeepThink no clickea Search",
                      "search" not in st["clicks"] and bool(res and res.get("noLevels")), str(res))
                page.close()

                popup.close()
            finally:
                context.close()
    finally:
        shutil.rmtree(profile, ignore_errors=True)

    print("\n".join(report))
    print(f"\n{len(report) - len(failures)}/{len(report)} checks passed")
    if failures:
        print("FAILED:", ", ".join(failures))
        sys.exit(1)


if __name__ == "__main__":
    main()
