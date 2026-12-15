# AI Model Autopilot

Extensión de Chrome (Manifest V3) que, al abrir un chat de IA, elige automáticamente el modelo configurado si está disponible. Nació para Gemini 4 Neon con pensamiento alto y ahora cubre también ChatGPT, Claude, DeepSeek y Z.ai en la misma extensión.

## Sitios y valores por defecto

- **Gemini** (`gemini.google.com`): modelo `neon` + pensamiento `high`.
- **ChatGPT** (`chatgpt.com`): opción `pro` del selector de inteligencia (sin nivel aparte).
- **Claude** (`claude.ai`): modelo `opus` + "Adaptive thinking" activado.
- **DeepSeek** (`chat.deepseek.com`): modo `expert` + DeepThink activado.
- **Z.ai** (`chat.z.ai`): modelo `GLM-5.4`.

Regla común: si el modelo pedido no está en el menú o está bloqueado/no disponible para la cuenta, no se cambia nada y el popup muestra el motivo. Si ya estaba aplicado, no se toca.

## Instalación (desempaquetada)

1. Descomprimí el ZIP en una carpeta fija (no la borres después).
2. Abrí `chrome://extensions` y activá **Modo de desarrollador**.
3. **Cargar descomprimida** → elegí la carpeta que contiene `manifest.json`.
4. Recargá las pestañas de los sitios que ya tenías abiertos.

## Uso

- Al abrir cualquiera de los sitios soportados, la extensión intenta aplicar la configuración del sitio.
- El popup (icono de la extensión) permite elegir el sitio, activar/desactivar por sitio, cambiar el texto a buscar en el menú y el nivel de pensamiento (donde aplica), y usar **Aplicar ahora** en la pestaña activa.
- Si interactuás con la página mientras la extensión está esperando o aplicando, se cancela para no pisarte.

## Notas de robustez

- El modelo se busca solo por nombres plausibles del menú; una descripción larga que mencione el modelo pedido no genera un falso positivo.
- Para niveles de pensamiento (Gemini/Claude/DeepSeek) no se sustituye silenciosamente otro nivel: si falta el nivel pedido se informa como aplicación parcial/fallida.
- Bloqueos detectados por `disabled`/`aria-disabled`, candado (icono/material), botón de upgrade o sufijo `upsell_`.
- Los selectores de Gemini se basan en el DOM observado de Gemini; Claude y ChatGPT en los adaptadores de OpenCLI (diciembre 2026); Z.ai se verificó contra la página pública de `chat.z.ai`.

## Desarrollo / pruebas

```
python3 tests/verify_extension.py
```

Carga la extensión real en Chromium con Playwright y corre 49 checks contra mocks de los cinco sitios (incluye regresiones de falsos positivos, niveles faltantes, bloqueos y cancelación).

Archivos:

- `manifest.json` — permisos y content scripts para los 5 hosts.
- `content.js` — detección de sitio + flujos por adaptador + popup messaging.
- `popup.html` / `popup.js` / `popup.css` — configuración por sitio.
- `tests/` — mocks y verificador end-to-end.
