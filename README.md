# Wizard Kick Control

Пульт для Kick-канала `kick.com/wizardjiocb`: OAuth, webhooks, AI-ответы через OpenRouter, команды, модерация и OBS overlays.

## Быстрый старт

```powershell
cd C:\Projects\kick.xedoc.ru
.\scripts\setup-env.ps1
npm install
npm run dev
```

Локальный UI: `http://localhost:5177`.

OpenRouter локально можно не копировать: `.env.example` уже указывает на `C:\Projects\llmstore.pro\.env` через `OPENROUTER_SOURCE_ENV`. На сервере лучше задать `OPENROUTER_API_KEY` напрямую.

## Kick app

В настройках Kick Developer укажи:

```text
Redirect URL: https://kick.xedoc.ru/auth/kick/callback
Webhook URL:  https://kick.xedoc.ru/api/kick/webhook
```

Нужные scopes уже перечислены в `.env.example`.

## Production

```powershell
npm install
npm run build
npm run start
```

PM2 config: `ecosystem.config.cjs`.
Nginx example: `deploy/nginx-kick.xedoc.ru.conf`.

Для nginx проксируй `https://kick.xedoc.ru` на `http://127.0.0.1:3030`.

OBS links появятся в пульте:

```text
https://kick.xedoc.ru/overlay/chat
https://kick.xedoc.ru/overlay/alerts
```
