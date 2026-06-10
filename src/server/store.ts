import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  AiRunRecord,
  BotSettings,
  ChatMessageRecord,
  DashboardState,
  EventRecord,
  KickConnectionState,
  ModerationRecord,
  RuntimeState,
} from '../shared/types.js';

interface OAuthStateRecord {
  state: string;
  codeVerifier: string;
  createdAt: string;
  expiresAt: string;
}

export interface KickTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  scope?: string;
  tokenType?: string;
}

export interface PersistedState {
  settings: BotSettings;
  chat: ChatMessageRecord[];
  events: EventRecord[];
  moderation: ModerationRecord[];
  aiRuns: AiRunRecord[];
  kick: KickConnectionState;
  kickTokens?: KickTokenSet;
  oauthStates: OAuthStateRecord[];
  runtime: RuntimeState;
}

const defaultSettings: BotSettings = {
  channelSlug: 'wizardjiocb',
  commandPrefix: '!',
  aiEnabled: true,
  botMode: 'mentions',
  model: 'openai/gpt-oss-120b:free',
  fallbackModels: ['openrouter/free', 'qwen/qwen3-coder:free', 'meta-llama/llama-3.3-70b-instruct:free'],
  temperature: 0.75,
  maxTokens: 180,
  persona: [
    'Ты живой чат-бот Kick-канала WizardJioCB.',
    'Отвечай по-русски, коротко, остроумно и дружелюбно.',
    'Не спорь с модераторами, не раскрывай секреты и не обещай действий, которых не можешь сделать.',
    'Ответ должен помещаться в одно сообщение Kick.',
  ].join(' '),
  triggerWords: ['wizard', 'визард', 'бот', 'ботик', '@wizardjiocb'],
  ignoredUsernames: ['wizardjiocb'],
  bannedWords: [],
  blockLinks: true,
  blockCaps: true,
  autoDeleteHighRisk: false,
  cooldownSeconds: 25,
  maxContextMessages: 14,
  botResponseType: 'bot',
  socialsText: 'Kick: kick.com/wizardjiocb | Проекты: projects.xedoc.ru',
  rulesText: 'Без спама, токсичности, скама и грязных ссылок. Шаманим весело, но по-человечески.',
  commands: [
    {
      name: 'ping',
      description: 'Проверка живости бота',
      response: 'pong, эфир слышу',
      enabled: true,
    },
    {
      name: 'rules',
      description: 'Правила чата',
      response: '{rules}',
      enabled: true,
    },
    {
      name: 'social',
      description: 'Ссылки канала',
      response: '{socials}',
      enabled: true,
    },
    {
      name: 'model',
      description: 'Текущая модель',
      response: 'Сейчас думаю через {model}',
      enabled: true,
    },
    {
      name: 'ai',
      description: 'Задать вопрос модели',
      response: '',
      aiPrompt: '{input}',
      enabled: true,
    },
    {
      name: 'ask',
      description: 'Задать вопрос модели',
      response: '',
      aiPrompt: '{input}',
      enabled: true,
    },
  ],
};

const defaultState: PersistedState = {
  settings: defaultSettings,
  chat: [],
  events: [],
  moderation: [],
  aiRuns: [],
  kick: {
    hasUserToken: false,
  },
  oauthStates: [],
  runtime: {
    lastBotReplyAtByUser: {},
    lastEventIdByKickMessageId: {},
  },
};

function mergeSettings(value?: Partial<BotSettings>): BotSettings {
  return {
    ...defaultSettings,
    ...value,
    fallbackModels: Array.isArray(value?.fallbackModels) ? value.fallbackModels : defaultSettings.fallbackModels,
    triggerWords: Array.isArray(value?.triggerWords) ? value.triggerWords : defaultSettings.triggerWords,
    ignoredUsernames: Array.isArray(value?.ignoredUsernames) ? value.ignoredUsernames : defaultSettings.ignoredUsernames,
    bannedWords: Array.isArray(value?.bannedWords) ? value.bannedWords : defaultSettings.bannedWords,
    commands: Array.isArray(value?.commands) ? value.commands : defaultSettings.commands,
  };
}

function hydrate(raw: Partial<PersistedState>): PersistedState {
  return {
    ...defaultState,
    ...raw,
    settings: mergeSettings(raw.settings),
    chat: Array.isArray(raw.chat) ? raw.chat : [],
    events: Array.isArray(raw.events) ? raw.events : [],
    moderation: Array.isArray(raw.moderation) ? raw.moderation : [],
    aiRuns: Array.isArray(raw.aiRuns) ? raw.aiRuns : [],
    kick: { ...defaultState.kick, ...raw.kick, hasUserToken: Boolean(raw.kickTokens?.accessToken || raw.kick?.hasUserToken) },
    oauthStates: Array.isArray(raw.oauthStates) ? raw.oauthStates : [],
    runtime: {
      ...defaultState.runtime,
      ...raw.runtime,
      lastBotReplyAtByUser: raw.runtime?.lastBotReplyAtByUser ?? {},
      lastEventIdByKickMessageId: raw.runtime?.lastEventIdByKickMessageId ?? {},
    },
  };
}

export class DataStore {
  private state: PersistedState;

  constructor(private readonly filePath: string) {
    this.state = this.load();
  }

  static fromDataDir(dataDir: string): DataStore {
    return new DataStore(resolve(dataDir, 'state.json'));
  }

  get(): PersistedState {
    return this.state;
  }

  update(mutator: (state: PersistedState) => void): PersistedState {
    mutator(this.state);
    this.trim();
    this.save();
    return this.state;
  }

  publicDashboard(envInfo: DashboardState['env']): DashboardState {
    return {
      settings: this.state.settings,
      chat: this.state.chat,
      events: this.state.events,
      moderation: this.state.moderation,
      aiRuns: this.state.aiRuns,
      kick: {
        ...this.state.kick,
        hasUserToken: Boolean(this.state.kickTokens?.accessToken),
        tokenExpiresAt: this.state.kickTokens?.expiresAt,
        scopes: this.state.kickTokens?.scope,
      },
      env: envInfo,
    };
  }

  createOAuthState(codeVerifier: string): string {
    const state = randomUUID();
    const now = new Date();
    const expires = new Date(now.getTime() + 10 * 60_000);
    this.update((draft) => {
      draft.oauthStates = draft.oauthStates.filter((item) => new Date(item.expiresAt).getTime() > now.getTime());
      draft.oauthStates.push({
        state,
        codeVerifier,
        createdAt: now.toISOString(),
        expiresAt: expires.toISOString(),
      });
    });
    return state;
  }

  consumeOAuthState(state: string): string | null {
    let verifier: string | null = null;
    this.update((draft) => {
      const now = Date.now();
      const found = draft.oauthStates.find((item) => item.state === state && new Date(item.expiresAt).getTime() > now);
      verifier = found?.codeVerifier ?? null;
      draft.oauthStates = draft.oauthStates.filter((item) => item.state !== state && new Date(item.expiresAt).getTime() > now);
    });
    return verifier;
  }

  private load(): PersistedState {
    if (!existsSync(this.filePath)) {
      return structuredClone(defaultState);
    }

    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PersistedState>;
      return hydrate(parsed);
    } catch {
      return structuredClone(defaultState);
    }
  }

  private save() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.state, null, 2));
  }

  private trim() {
    this.state.chat = this.state.chat.slice(-250);
    this.state.events = this.state.events.slice(-250);
    this.state.moderation = this.state.moderation.slice(-150);
    this.state.aiRuns = this.state.aiRuns.slice(-100);
  }
}
