import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { ChatMessageRecord, ChatSender, EventRecord, ModerationRecord } from '../shared/types.js';
import type { DataStore } from './store.js';
import type { KickClient } from './kick.js';
import type { OpenRouterClient } from './openrouter.js';

type KickWebhookPayload = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseSender(value: unknown, fallbackName = 'viewer'): ChatSender {
  const sender = asRecord(value);
  const identity = asRecord(sender.identity);
  const badges = Array.isArray(identity.badges)
    ? identity.badges.map((badge) => readString(asRecord(badge).type || asRecord(badge).text)).filter(Boolean)
    : [];

  return {
    userId: readNumber(sender.user_id),
    username: readString(sender.username, fallbackName),
    channelSlug: readString(sender.channel_slug, undefined as unknown as string),
    profilePicture: readString(sender.profile_picture, undefined as unknown as string),
    isVerified: Boolean(sender.is_verified),
    badges,
    color: readString(identity.username_color, undefined as unknown as string),
  };
}

function clipKickMessage(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > 480 ? `${normalized.slice(0, 477)}...` : normalized;
}

function isLikelyLink(text: string): boolean {
  return /https?:\/\/|www\.|discord\.gg|t\.me|\.ru\b|\.com\b|\.net\b|\.org\b/i.test(text);
}

function capsRatio(text: string): number {
  const letters = text.replace(/[^a-zа-яё]/gi, '');
  if (letters.length < 12) return 0;
  const caps = letters.replace(/[^A-ZА-ЯЁ]/g, '').length;
  return caps / letters.length;
}

export class BotEngine {
  constructor(
    private readonly store: DataStore,
    private readonly kick: KickClient,
    private readonly openRouter: OpenRouterClient,
  ) {}

  async processWebhook(req: Request, payload: KickWebhookPayload): Promise<void> {
    const eventType = req.header('Kick-Event-Type') || 'unknown';
    const eventVersion = req.header('Kick-Event-Version') || undefined;
    const kickMessageId = req.header('Kick-Event-Message-Id') || randomUUID();

    if (this.store.get().runtime.lastEventIdByKickMessageId[kickMessageId]) {
      return;
    }

    const event = this.createEvent(eventType, eventVersion, payload);
    this.store.update((draft) => {
      draft.runtime.lastEventIdByKickMessageId[kickMessageId] = event.id;
      draft.events.push(event);
    });

    if (eventType === 'chat.message.sent') {
      await this.processChatPayload(payload);
      return;
    }

    if (eventType === 'livestream.status.updated') {
      const isLive = Boolean(payload.is_live);
      this.store.update((draft) => {
        draft.kick.isLive = isLive;
        draft.kick.streamTitle = readString(payload.title, draft.kick.streamTitle);
        draft.kick.startedAt = readString(payload.started_at, draft.kick.startedAt);
        if (isLive && payload.started_at) {
          draft.runtime.lastStreamStartedAt = readString(payload.started_at);
        }
      });
    }
  }

  async processChatPayload(payload: KickWebhookPayload, waitForBot = false): Promise<void> {
    const message = this.messageFromPayload(payload);
    const moderation = this.evaluateModeration(message);

    this.store.update((draft) => {
      draft.chat.push(message);
      if (moderation) {
        draft.moderation.push(moderation);
      }
    });

    if (moderation?.action === 'delete' && this.store.get().settings.autoDeleteHighRisk && message.platformMessageId) {
      await this.kick.deleteChatMessage(message.platformMessageId).catch(() => undefined);
      this.store.update((draft) => {
        const found = draft.chat.find((item) => item.id === message.id);
        if (found) found.deleted = true;
        const mod = draft.moderation.find((item) => item.id === moderation.id);
        if (mod) mod.status = 'acted';
      });
    }

    const work = this.maybeRespond(message);
    if (waitForBot) {
      await work;
    } else {
      void work.catch((error) => this.recordAiError(error, 'background'));
    }
  }

  async simulateViewerMessage(username: string, content: string): Promise<void> {
    await this.processChatPayload({
      message_id: randomUUID(),
      content,
      sender: {
        user_id: Math.floor(Math.random() * 1000000),
        username,
        channel_slug: username.toLowerCase(),
        identity: {
          username_color: '#55e6c1',
          badges: [],
        },
      },
      broadcaster: {
        username: this.store.get().settings.channelSlug,
      },
      created_at: nowIso(),
    }, true);
  }

  private messageFromPayload(payload: KickWebhookPayload): ChatMessageRecord {
    const sender = parseSender(payload.sender);
    const repliesTo = asRecord(payload.replies_to);

    return {
      id: randomUUID(),
      platformMessageId: readString(payload.message_id, undefined as unknown as string),
      kind: 'viewer',
      sender,
      content: readString(payload.content),
      createdAt: readString(payload.created_at, nowIso()),
      replyToMessageId: readString(repliesTo.message_id, undefined as unknown as string),
    };
  }

  private createEvent(type: string, version: string | undefined, payload: KickWebhookPayload): EventRecord {
    const sender = parseSender(payload.sender || payload.follower || payload.subscriber || payload.gifter || payload.moderator, '');
    const titleMap: Record<string, string> = {
      'chat.message.sent': `Сообщение от ${sender.username || 'чата'}`,
      'channel.followed': `Новый фолловер: ${parseSender(payload.follower).username}`,
      'channel.subscription.new': `Новая подписка: ${parseSender(payload.subscriber).username}`,
      'channel.subscription.renewal': `Продление подписки: ${parseSender(payload.subscriber).username}`,
      'channel.subscription.gifts': `Подарочные подписки от ${parseSender(payload.gifter).username}`,
      'channel.reward.redemption.updated': `Награда: ${readString(asRecord(payload.reward).title, 'reward')}`,
      'livestream.status.updated': Boolean(payload.is_live) ? 'Стрим начался' : 'Стрим завершился',
      'livestream.metadata.updated': 'Метаданные стрима обновлены',
      'moderation.banned': `Бан: ${parseSender(payload.banned_user).username}`,
      'kicks.gifted': `KICKs от ${parseSender(payload.sender).username}`,
    };

    return {
      id: randomUUID(),
      type,
      version,
      createdAt: nowIso(),
      title: titleMap[type] ?? type,
      subtitle: readString(payload.content || payload.title || asRecord(payload.gift).message, undefined as unknown as string),
      payload,
    };
  }

  private evaluateModeration(message: ChatMessageRecord): ModerationRecord | null {
    const settings = this.store.get().settings;
    const content = message.content;
    const lowered = content.toLowerCase();
    const reasons: string[] = [];
    let score = 0;
    let action: ModerationRecord['action'] = 'none';

    for (const word of settings.bannedWords) {
      const normalized = word.trim().toLowerCase();
      if (normalized && lowered.includes(normalized)) {
        reasons.push(`banned word: ${normalized}`);
        score += 0.75;
      }
    }

    if (settings.blockLinks && isLikelyLink(content)) {
      reasons.push('link');
      score += 0.45;
    }

    if (settings.blockCaps && capsRatio(content) > 0.72) {
      reasons.push('caps');
      score += 0.25;
    }

    const recentSame = this.store.get().chat
      .filter((item) => item.sender.username.toLowerCase() === message.sender.username.toLowerCase())
      .slice(-5)
      .filter((item) => item.content.trim().toLowerCase() === lowered.trim());
    if (recentSame.length >= 2) {
      reasons.push('repeat');
      score += 0.35;
    }

    if (score >= 0.75) action = 'delete';
    else if (score >= 0.45) action = 'watch';

    if (!reasons.length) return null;

    return {
      id: randomUUID(),
      messageId: message.id,
      platformMessageId: message.platformMessageId,
      userId: message.sender.userId,
      username: message.sender.username,
      content: message.content,
      score: Math.min(1, score),
      action,
      reasons,
      status: 'open',
      createdAt: nowIso(),
    };
  }

  private async maybeRespond(message: ChatMessageRecord): Promise<void> {
    const settings = this.store.get().settings;
    if (!settings.aiEnabled || settings.botMode === 'off') return;
    if (settings.ignoredUsernames.map((item) => item.toLowerCase()).includes(message.sender.username.toLowerCase())) return;
    if (this.isOnCooldown(message.sender.username)) return;

    const command = this.parseCommand(message.content);
    if (command) {
      await this.respondToCommand(message, command.name, command.input);
      return;
    }

    if (settings.botMode === 'commands') return;

    const shouldAnswerMention = settings.triggerWords.some((word) => {
      const normalized = word.trim().toLowerCase();
      return normalized && message.content.toLowerCase().includes(normalized);
    });

    if (settings.botMode === 'mentions' && !shouldAnswerMention) return;
    if (settings.botMode === 'auto' || shouldAnswerMention) {
      await this.respondWithAi(message, message.content);
    }
  }

  private parseCommand(content: string): { name: string; input: string } | null {
    const prefix = this.store.get().settings.commandPrefix;
    if (!content.startsWith(prefix)) return null;
    const [rawName = '', ...rest] = content.slice(prefix.length).trim().split(/\s+/);
    const name = rawName.toLowerCase();
    if (!name) return null;
    return { name, input: rest.join(' ').trim() };
  }

  private async respondToCommand(message: ChatMessageRecord, name: string, input: string): Promise<void> {
    const settings = this.store.get().settings;
    const command = settings.commands.find((item) => item.enabled && item.name.toLowerCase() === name);

    if (name === 'clip') {
      await this.sendBotMessage('Момент пометил в таймлайне. Если OBS пишет запись, ищи эту минуту после эфира.', message);
      return;
    }

    if (name === 'uptime') {
      await this.sendBotMessage(this.formatUptime(), message);
      return;
    }

    if (!command) return;

    if (command.aiPrompt !== undefined) {
      await this.respondWithAi(message, command.aiPrompt.replace('{input}', input || message.content));
      return;
    }

    const response = command.response
      .replace('{rules}', settings.rulesText)
      .replace('{socials}', settings.socialsText)
      .replace('{model}', settings.model)
      .replace('{input}', input);
    await this.sendBotMessage(response, message);
  }

  private async respondWithAi(message: ChatMessageRecord, userPrompt: string): Promise<void> {
    const settings = this.store.get().settings;
    const runId = randomUUID();
    const context = this.store.get().chat
      .slice(-settings.maxContextMessages)
      .map((item) => `${item.sender.username}: ${item.content}`)
      .join('\n');
    const prompt = [
      `Канал: ${settings.channelSlug}`,
      `Зритель: ${message.sender.username}`,
      `Сообщение: ${userPrompt}`,
      context ? `Последний чат:\n${context}` : '',
    ].filter(Boolean).join('\n\n');

    this.store.update((draft) => {
      draft.aiRuns.push({
        id: runId,
        model: settings.model,
        prompt: userPrompt,
        status: 'running',
        createdAt: nowIso(),
      });
    });

    try {
      const result = await this.openRouter.chatCompletion({
        model: settings.model,
        fallbackModels: settings.fallbackModels,
        messages: [
          {
            role: 'system',
            content: `${settings.persona} Ответь максимум 360 символов, без markdown и без длинных списков.`,
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
        temperature: settings.temperature,
        maxTokens: settings.maxTokens,
      });

      const text = clipKickMessage(result.text);
      this.store.update((draft) => {
        const run = draft.aiRuns.find((item) => item.id === runId);
        if (run) {
          run.status = 'ok';
          run.response = text;
          run.model = result.model;
          run.finishedAt = nowIso();
          run.attempts = result.attempts;
        }
      });
      await this.sendBotMessage(text, message, result.model);
    } catch (error) {
      this.recordAiError(error, runId);
    }
  }

  private async sendBotMessage(content: string, replyTo: ChatMessageRecord, aiModel?: string): Promise<void> {
    const text = clipKickMessage(content);
    if (!text) return;

    const result: { messageId?: string; dryRun?: boolean } = await this.kick.sendChatMessage(text, {
      replyToMessageId: replyTo.platformMessageId,
    }).catch(() => ({ dryRun: true }));

    this.store.update((draft) => {
      draft.runtime.lastBotReplyAtByUser[replyTo.sender.username.toLowerCase()] = nowIso();
      draft.chat.push({
        id: randomUUID(),
        platformMessageId: result.messageId,
        kind: 'bot',
        sender: {
          username: 'Wizard Bot',
          channelSlug: draft.settings.channelSlug,
        },
        content: text,
        createdAt: nowIso(),
        replyToMessageId: replyTo.platformMessageId,
        dryRun: result.dryRun,
        aiModel,
      });
    });
  }

  private isOnCooldown(username: string): boolean {
    const settings = this.store.get().settings;
    const last = this.store.get().runtime.lastBotReplyAtByUser[username.toLowerCase()];
    if (!last) return false;
    return Date.now() - new Date(last).getTime() < settings.cooldownSeconds * 1000;
  }

  private formatUptime(): string {
    const started = this.store.get().runtime.lastStreamStartedAt || this.store.get().kick.startedAt;
    if (!started) return 'Пока не знаю аптайм, Kick еще не прислал старт стрима.';
    const delta = Date.now() - new Date(started).getTime();
    if (delta <= 0) return 'Стрим только что стартанул.';
    const hours = Math.floor(delta / 3_600_000);
    const minutes = Math.floor((delta % 3_600_000) / 60_000);
    return `Стрим идет ${hours}ч ${minutes}м`;
  }

  private recordAiError(error: unknown, runId: string) {
    const message = error instanceof Error ? error.message : 'Unknown AI error';
    this.store.update((draft) => {
      const run = draft.aiRuns.find((item) => item.id === runId);
      if (run) {
        run.status = 'error';
        run.error = message;
        run.finishedAt = nowIso();
      } else {
        draft.aiRuns.push({
          id: randomUUID(),
          model: draft.settings.model,
          prompt: 'background',
          status: 'error',
          error: message,
          createdAt: nowIso(),
          finishedAt: nowIso(),
        });
      }
    });
  }
}
