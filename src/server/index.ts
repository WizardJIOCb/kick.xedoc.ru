import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from './env.js';
import { DataStore } from './store.js';
import { OpenRouterClient } from './openrouter.js';
import { KickApiError, KickClient } from './kick.js';
import { BotEngine } from './bot.js';
import type { BotSettings } from '../shared/types.js';

const clientDist = resolve(process.cwd(), 'dist/client');

const app = express();
const store = DataStore.fromDataDir(env.DATA_DIR);
const openRouter = new OpenRouterClient(env.OPENROUTER_API_KEY, env.OPENROUTER_SITE_URL, env.OPENROUTER_APP_TITLE);
const kick = new KickClient(store);
const bot = new BotEngine(store, kick, openRouter);

app.use(express.json({
  limit: '1mb',
  verify: (req, _res, buf) => {
    (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
  },
}));

function envInfo() {
  return {
    publicBaseUrl: env.PUBLIC_BASE_URL,
    webhookUrl: `${env.PUBLIC_BASE_URL}/api/kick/webhook`,
    callbackUrl: env.KICK_REDIRECT_URI,
    openRouterReady: openRouter.ready,
    kickAppReady: kick.appReady,
    adminAuthEnabled: env.adminAuthEnabled,
  };
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!env.adminAuthEnabled) {
    next();
    return;
  }

  const auth = req.header('Authorization') || '';
  const bearer = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
  const token = req.header('X-Admin-Token') || bearer || String(req.query.token || '');
  if (token === env.ADMIN_TOKEN) {
    next();
    return;
  }

  res.status(401).json({ error: 'ADMIN_TOKEN_REQUIRED' });
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'kick.xedoc.ru',
    env: envInfo(),
  });
});

app.get('/api/dashboard', requireAdmin, (_req, res) => {
  res.json(store.publicDashboard(envInfo()));
});

app.patch('/api/settings', requireAdmin, (req, res) => {
  const patch = req.body as Partial<BotSettings>;
  store.update((draft) => {
    draft.settings = {
      ...draft.settings,
      ...patch,
      fallbackModels: Array.isArray(patch.fallbackModels) ? patch.fallbackModels : draft.settings.fallbackModels,
      triggerWords: Array.isArray(patch.triggerWords) ? patch.triggerWords : draft.settings.triggerWords,
      ignoredUsernames: Array.isArray(patch.ignoredUsernames) ? patch.ignoredUsernames : draft.settings.ignoredUsernames,
      bannedWords: Array.isArray(patch.bannedWords) ? patch.bannedWords : draft.settings.bannedWords,
      commands: Array.isArray(patch.commands) ? patch.commands : draft.settings.commands,
    };
  });
  res.json(store.publicDashboard(envInfo()).settings);
});

app.get('/api/openrouter/free-models', requireAdmin, async (_req, res, next) => {
  try {
    res.json(await openRouter.listFreeModels());
  } catch (error) {
    next(error);
  }
});

app.post('/api/openrouter/test', requireAdmin, async (req, res, next) => {
  try {
    const settings = store.get().settings;
    const result = await openRouter.chatCompletion({
      model: String(req.body?.model || settings.model),
      fallbackModels: settings.fallbackModels,
      temperature: settings.temperature,
      maxTokens: settings.maxTokens,
      messages: [
        { role: 'system', content: settings.persona },
        { role: 'user', content: String(req.body?.prompt || 'Скажи коротко, что бот готов к эфиру.') },
      ],
      timeoutMs: 45_000,
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get('/auth/kick', (_req, res, next) => {
  try {
    res.redirect(kick.createAuthorizationUrl());
  } catch (error) {
    next(error);
  }
});

app.get('/auth/kick/callback', async (req, res, next) => {
  try {
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    if (!code || !state) {
      throw new KickApiError('Kick callback misses code or state', 400);
    }
    await kick.handleOAuthCallback(code, state);
    res.type('html').send('<script>window.location.href="/";</script><p>Kick connected. You can close this tab.</p>');
  } catch (error) {
    next(error);
  }
});

app.post('/api/kick/webhook', async (req, res, next) => {
  try {
    const ok = await kick.verifyWebhookRequest(req);
    if (!ok) {
      res.status(401).json({ error: 'INVALID_KICK_SIGNATURE' });
      return;
    }
    void bot.processWebhook(req, req.body).catch((error) => {
      store.update((draft) => {
        draft.aiRuns.push({
          id: randomUUID(),
          model: draft.settings.model,
          prompt: 'webhook',
          status: 'error',
          error: error instanceof Error ? error.message : 'Webhook processing failed',
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
      });
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/dev/simulate-chat', requireAdmin, async (req, res, next) => {
  try {
    await bot.simulateViewerMessage(String(req.body?.username || 'testviewer'), String(req.body?.content || '!ping'));
    res.json(store.publicDashboard(envInfo()));
  } catch (error) {
    next(error);
  }
});

app.post('/api/kick/send-message', requireAdmin, async (req, res, next) => {
  try {
    const content = String(req.body?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: 'EMPTY_MESSAGE' });
      return;
    }
    const result = await kick.sendChatMessage(content);
    store.update((draft) => {
      draft.chat.push({
        id: randomUUID(),
        platformMessageId: result.messageId,
        kind: 'bot',
        sender: { username: 'Wizard Bot', channelSlug: draft.settings.channelSlug },
        content,
        createdAt: new Date().toISOString(),
        dryRun: result.dryRun,
      });
    });
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

app.post('/api/kick/messages/:messageId/delete', requireAdmin, async (req, res, next) => {
  try {
    const messageId = String(req.params.messageId);
    await kick.deleteChatMessage(messageId);
    store.update((draft) => {
      const item = draft.chat.find((message) => message.platformMessageId === messageId);
      if (item) item.deleted = true;
    });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/kick/moderation/ban', requireAdmin, async (req, res, next) => {
  try {
    await kick.banUser(Number(req.body?.userId), {
      duration: req.body?.duration ? Number(req.body.duration) : undefined,
      reason: String(req.body?.reason || 'moderated from Wizard Control'),
    });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/kick/moderation/unban', requireAdmin, async (req, res, next) => {
  try {
    await kick.unbanUser(Number(req.body?.userId));
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/kick/subscriptions/sync', requireAdmin, async (_req, res, next) => {
  try {
    res.json(await kick.subscribeDefaultEvents());
  } catch (error) {
    next(error);
  }
});

app.post('/api/kick/channel', requireAdmin, async (req, res, next) => {
  try {
    await kick.updateChannelMetadata({
      streamTitle: req.body?.streamTitle ? String(req.body.streamTitle) : undefined,
      categoryId: req.body?.categoryId ? Number(req.body.categoryId) : undefined,
      customTags: Array.isArray(req.body?.customTags) ? req.body.customTags.map(String) : undefined,
    });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.get('/api/public/overlay-state', (_req, res) => {
  const state = store.get();
  res.json({
    settings: {
      channelSlug: state.settings.channelSlug,
    },
    chat: state.chat.slice(-30),
    events: state.events.slice(-20),
    kick: state.kick,
  });
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API_NOT_FOUND' });
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status = error instanceof KickApiError ? error.status : typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : 500;
  const message = error instanceof Error ? error.message : 'Unknown server error';
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: message,
    details: (error as { details?: unknown }).details,
  });
});

if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get(/.*/, (_req, res) => {
    res.sendFile(resolve(clientDist, 'index.html'));
  });
}

app.listen(env.PORT, env.HOST, () => {
  console.log(`Wizard Kick Control listening on http://${env.HOST}:${env.PORT}`);
});
