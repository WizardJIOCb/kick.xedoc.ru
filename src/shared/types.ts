export type BotMode = 'off' | 'commands' | 'mentions' | 'auto';
export type ChatMessageKind = 'viewer' | 'bot' | 'system';
export type ModerationAction = 'none' | 'watch' | 'delete' | 'timeout' | 'ban';

export interface BotCommand {
  name: string;
  description: string;
  response: string;
  enabled: boolean;
  aiPrompt?: string;
}

export interface BotSettings {
  channelSlug: string;
  broadcasterUserId?: number;
  commandPrefix: string;
  aiEnabled: boolean;
  botMode: BotMode;
  model: string;
  fallbackModels: string[];
  temperature: number;
  maxTokens: number;
  persona: string;
  triggerWords: string[];
  ignoredUsernames: string[];
  bannedWords: string[];
  blockLinks: boolean;
  blockCaps: boolean;
  autoDeleteHighRisk: boolean;
  cooldownSeconds: number;
  maxContextMessages: number;
  botResponseType: 'bot' | 'user';
  commands: BotCommand[];
  socialsText: string;
  rulesText: string;
}

export interface ChatSender {
  userId?: number;
  username: string;
  channelSlug?: string;
  profilePicture?: string;
  isVerified?: boolean;
  badges?: string[];
  color?: string;
}

export interface ChatMessageRecord {
  id: string;
  platformMessageId?: string;
  kind: ChatMessageKind;
  sender: ChatSender;
  content: string;
  createdAt: string;
  replyToMessageId?: string;
  deleted?: boolean;
  dryRun?: boolean;
  aiModel?: string;
}

export interface EventRecord {
  id: string;
  type: string;
  version?: string;
  createdAt: string;
  title: string;
  subtitle?: string;
  payload: unknown;
}

export interface ModerationRecord {
  id: string;
  messageId: string;
  platformMessageId?: string;
  userId?: number;
  username: string;
  content: string;
  score: number;
  action: ModerationAction;
  reasons: string[];
  status: 'open' | 'ignored' | 'acted';
  createdAt: string;
}

export interface AiRunRecord {
  id: string;
  model: string;
  prompt: string;
  response?: string;
  status: 'running' | 'ok' | 'error';
  error?: string;
  createdAt: string;
  finishedAt?: string;
  attempts?: string[];
}

export interface KickConnectionState {
  hasUserToken: boolean;
  tokenExpiresAt?: string;
  scopes?: string;
  channelTitle?: string;
  isLive?: boolean;
  streamTitle?: string;
  startedAt?: string;
}

export interface RuntimeState {
  lastBotReplyAtByUser: Record<string, string>;
  lastStreamStartedAt?: string;
  lastEventIdByKickMessageId: Record<string, string>;
}

export interface DashboardState {
  settings: BotSettings;
  chat: ChatMessageRecord[];
  events: EventRecord[];
  moderation: ModerationRecord[];
  aiRuns: AiRunRecord[];
  kick: KickConnectionState;
  env: {
    publicBaseUrl: string;
    webhookUrl: string;
    callbackUrl: string;
    openRouterReady: boolean;
    kickAppReady: boolean;
    adminAuthEnabled: boolean;
  };
}

export interface FreeModelInfo {
  id: string;
  name: string;
  contextLength?: number;
}
