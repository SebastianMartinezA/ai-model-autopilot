<p align="center">
  <img src="assets/banner.png" alt="AI Model Autopilot: One extension. Every AI chat. Your model, automatically." width="100%">
</p>

# AI Model Autopilot

Extensión de Chrome (Manifest V3) que, al abrir un chat de IA, elige automáticamente tu modelo (y el nivel de razonamiento cuando existe) si está disponible. Nació para Gemini 4 Neon con pensamiento alto y cubre en la misma extensión: **Gemini, ChatGPT, Claude, DeepSeek y Z.ai**.

## Qué hace

- **Gemini** (`gemini.google.com`): selecciona `neon` (coincide con "Gemini 4 Neon") y nivel de pensamiento **Alto**.
- **ChatGPT** (`chatgpt.com`): elige la opción **`pro`** del selector unificado de inteligencia.
- **Claude** (`claude.ai`): elige **`opus`** y activa **Adaptive thinking**.
- **DeepSeek** (`chat.deepseek.com`): elige modo **`expert`** y activa **DeepThink**.
- **Z.ai** (`chat.z.ai`): elige **`GLM-5.4`** (verificado contra el sitio público; las opciones trabadas se detectan y se saltean).

Reglas comunes:

- Si el modelo pedido no aparece en el menú o está bloqueado / no disponible para tu cuenta, **no se cambia nada** y el popup te dice por qué.
- Si ya estaba aplicado, no se toca (no abre el menú).
- Si interactuás con la página mientras espera o aplica, se cancela para no pisarte.
- En Gemini mantiene un watchdog corto: si la web resetea el modelo justo después de abrir, lo vuelve a aplicar.

## Instalación

1. Descargá y descomprimí el ZIP en una carpeta fija (no la borres después).
2. Abrí `chrome://extensions` y activá **Modo de desarrollador**.
3. Tocá **Cargar descomprimida** y elegí la carpeta que contiene `manifest.json`.
4. Recargá las pestañas de los sitios ya abiertos.

## Uso

El popup (icono de la extensión) trae:

- Selector de **sitio** (detecta el sitio de la pestaña activa al abrir).
- **Activar/desactivar** por sitio.
- **Modelo**: texto a buscar en el menú (por defecto los de arriba).
- **Nivel de pensamiento** (Gemini, Claude, DeepSeek): Alto / Medio / Bajo / No tocar.
- **Aplicar ahora** en la pestaña activa.
- Estado del último intento en ese sitio.

Las preferencias se guardan en `chrome.storage.local` y, al abrir un sitio, el content script decide qué hacer sin pedir permisos extra.

## Detalles de robustez

- **Sin falsos positivos por descripciones**: el modelo se busca solo sobre candidatos con forma de nombre de modelo (no sobre una descripción larga que mencione "Neon").
- **Sin cambios silenciosos de nivel**: si falta Alto en Gemini, no elige Medio; informa aplicación parcial/fallida.
- **Bloqueos**: detecta `disabled`, `aria-disabled`, candados por icono/`data-mat-icon-name`, botones "Upgrade" y sufijos `upsell_`.
- **Confirmación real**: cada flujo verifica en el DOM/picker que el modelo quedó seleccionado antes de reportar ok; si el menú se cierra sin cambiar el valor, reabre y revisa el estado real.
- **DeepSeek estricto**: sin DeepThink visible no toca otro toggle (Search); sin la opción pedida no cae a un índice por posición salvo que el menú tenga exactamente las tres opciones con etiquetas desconocidas.
- **Cancelación**: desactivar la extensión o usar la página durante la espera/aplicación incrementa un token de ejecución y cancela el flujo en curso.

## Estructura

```
manifest.json        Permisos y content script para los 5 hosts
content.js           Detección de sitio + un flujo por proveedor + watchdog Gemini
popup.html/js/css    Configuración multi-sitio y estado
icons/               Iconos 16/48/128
assets/banner.png    Banner del README (generado con Codex image_gen)
tests/               Mocks de DOM y verificador Playwright end-to-end
```

## Pruebas

```bash
python3 tests/verify_extension.py
```

Carga la extensión real en Chromium vía Playwright y corre **53 checks** contra mocks de los cinco sitios: flujos nested/inline, etiquetas en español y japonés, descripciones que mencionan otro modelo, niveles faltantes, bloqueos por candado sin `aria-disabled`, cancelación por desactivación/interacción, recovery tras reset tardío, `Aplicar ahora` manual, guardado desde popup, bloqueos por sitio, confirmaciones falsas en Claude y DeepSeek sin sustituto posicional.

## Limitaciones conocidas

- Los selectores dependen del DOM de cada proveedor y pueden cambiar cuando actualicen la UI; por eso todo fallo de detección es no-op y queda visible en el popup.
- Los selectores de Claude y ChatGPT están basados en los adaptadores web de OpenCLI (diciembre 2026) y probados con mocks fieles; el de Z.ai se verificó contra `chat.z.ai` público.
- No aplica a chats de IA fuera de los cinco sitios listados.
