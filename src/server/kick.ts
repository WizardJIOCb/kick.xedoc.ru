import { createHash, randomBytes, verify } from 'node:crypto';
import type { Request } from 'express';
import type { DataStore, KickTokenSet } from './store.js';
import { env } from './env.js';

const KICK_API_BASE = 'https://api.kick.com/public/v1';
const KICK_AUTH_BASE = 'https://id.kick.com';

interface KickTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number | string;
  token_type?: string;
  scope?: string;
}

interface KickChannelResponse {
  data?: Array<{
    broadcaster_user_id?: number;
    channel_description?: string;
    slug?: string;
    stream_title?: string;
    category?: { name?: string };
  }>;
}

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64url');
}

function computeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function tokenExpiresAt(expiresIn?: number | string): string | undefined {
  const seconds = Number(expiresIn);
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return new Date(Date.now() + seconds * 1000).toISOString();
}

export class KickApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export class KickClient {
  private publicKeyCache?: string;

  constructor(private readonly store: DataStore) {}

  get appReady(): boolean {
    return Boolean(env.KICK_CLIENT_ID && env.KICK_CLIENT_SECRET);
  }

  createAuthorizationUrl(): string {
    if (!this.appReady) {
      throw new KickApiError('Kick Client ID and Secret are not configured', 500);
    }

    const verifier = base64Url(randomBytes(48));
    const state = this.store.createOAuthState(verifier);
    const url = new URL('/oauth/authorize', KICK_AUTH_BASE);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', env.KICK_CLIENT_ID);
    url.searchParams.set('redirect_uri', env.KICK_REDIRECT_URI);
    url.searchParams.set('scope', env.KICK_SCOPES);
    url.searchParams.set('code_challenge', computeChallenge(verifier));
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    return url.toString();
  }

  async handleOAuthCallback(code: string, state: string): Promise<void> {
    const verifier = this.store.consumeOAuthState(state);
    if (!verifier) {
      throw new KickApiError('OAuth state expired or invalid', 400);
    }

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: env.KICK_CLIENT_ID,
      client_secret: env.KICK_CLIENT_SECRET,
      redirect_uri: env.KICK_REDIRECT_URI,
      code_verifier: verifier,
      code,
    });

    const token = await this.requestToken(body);
    this.saveToken(token);
    await this.refreshChannelInfo().catch(() => undefined);
  }

  async sendChatMessage(content: string, options?: { replyToMessageId?: string }): Promise<{ messageId?: string; dryRun?: boolean }> {
    const settings = this.store.get().settings;
    if (!this.store.get().kickTokens?.accessToken) {
      return { dryRun: true };
    }

    const body: Record<string, unknown> = {
      content: content.slice(0, 500),
      type: settings.botResponseType,
    };

    if (settings.botResponseType === 'user' && settings.broadcasterUserId) {
      body.broadcaster_user_id = settings.broadcasterUserId;
    }
    if (options?.replyToMessageId) {
      body.reply_to_message_id = options.replyToMessageId;
    }

    const result = await this.apiRequest<{ data?: { message_id?: string } }>('/chat', {
      method: 'POST',
      body: JSON.stringify(body),
    });

    return { messageId: result.data?.message_id };
  }

  async deleteChatMessage(messageId: string): Promise<void> {
    await this.apiRequest(`/chat/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
  }

  async banUser(userId: number, options: { duration?: number; reason?: string } = {}): Promise<void> {
    const broadcasterUserId = this.store.get().settings.broadcasterUserId;
    if (!broadcasterUserId) {
      throw new KickApiError('Broadcaster user id is unknown. Connect Kick or set it in settings.', 400);
    }

    await this.apiRequest('/moderation/bans', {
      method: 'POST',
      body: JSON.stringify({
        broadcaster_user_id: broadcasterUserId,
        user_id: userId,
        duration: options.duration,
        reason: options.reason?.slice(0, 100),
      }),
    });
  }

  async unbanUser(userId: number): Promise<void> {
    const broadcasterUserId = this.store.get().settings.broadcasterUserId;
    if (!broadcasterUserId) {
      throw new KickApiError('Broadcaster user id is unknown. Connect Kick or set it in settings.', 400);
    }

    await this.apiRequest('/moderation/bans', {
      method: 'DELETE',
      body: JSON.stringify({
        broadcaster_user_id: broadcasterUserId,
        user_id: userId,
      }),
    });
  }

  async subscribeDefaultEvents(): Promise<unknown> {
    const settings = this.store.get().settings;
    const body: Record<string, unknown> = {
      method: 'webhook',
      events: [
        { name: 'chat.message.sent', version: 1 },
        { name: 'channel.followed', version: 1 },
        { name: 'channel.subscription.new', version: 1 },
        { name: 'channel.subscription.renewal', version: 1 },
        { name: 'channel.subscription.gifts', version: 1 },
        { name: 'channel.reward.redemption.updated', version: 1 },
        { name: 'livestream.status.updated', version: 1 },
        { name: 'livestream.metadata.updated', version: 1 },
        { name: 'moderation.banned', version: 1 },
        { name: 'kicks.gifted', version: 1 },
      ],
    };

    if (settings.broadcasterUserId) {
      body.broadcaster_user_id = settings.broadcasterUserId;
    }

    return this.apiRequest('/events/subscriptions', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async updateChannelMetadata(input: { streamTitle?: string; categoryId?: number; customTags?: string[] }): Promise<void> {
    await this.apiRequest('/channels', {
      method: 'PATCH',
      body: JSON.stringify({
        stream_title: input.streamTitle,
        category_id: input.categoryId,
        custom_tags: input.customTags,
      }),
    });
  }

  async refreshChannelInfo(): Promise<void> {
    const slug = this.store.get().settings.channelSlug;
    const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
    const response = await this.apiRequest<KickChannelResponse>(`/channels${query}`);
    const channel = response.data?.[0];
    if (!channel) return;

    this.store.update((draft) => {
      draft.settings.broadcasterUserId = channel.broadcaster_user_id ?? draft.settings.broadcasterUserId;
      draft.kick.channelTitle = channel.slug ?? draft.kick.channelTitle;
      draft.kick.streamTitle = channel.stream_title ?? draft.kick.streamTitle;
    });
  }

  async verifyWebhookRequest(req: Request): Promise<boolean> {
    if (env.KICK_SKIP_SIGNATURE_VERIFY) return true;

    const signature = req.header('Kick-Event-Signature');
    const messageId = req.header('Kick-Event-Message-Id');
    const timestamp = req.header('Kick-Event-Message-Timestamp');
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;

    if (!signature || !messageId || !timestamp || !rawBody) {
      return false;
    }

    const sentAt = new Date(timestamp).getTime();
    if (!Number.isFinite(sentAt)) return false;
    const skewSeconds = Math.abs(Date.now() - sentAt) / 1000;
    if (skewSeconds > env.KICK_WEBHOOK_TIME_TOLERANCE_SECONDS) return false;

    const publicKey = await this.getPublicKey();
    const signedPayload = Buffer.from(`${messageId}.${timestamp}.${rawBody.toString('utf8')}`);
    return verify('RSA-SHA256', signedPayload, publicKey, Buffer.from(signature, 'base64'));
  }

  private async apiRequest<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getValidToken();
    const response = await fetch(`${KICK_API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...init.headers,
      },
    });

    if (!response.ok) {
      throw new KickApiError(`Kick API request failed: ${response.status}`, response.status, await safeJson(response));
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }

  private async getValidToken(): Promise<KickTokenSet> {
    const token = this.store.get().kickTokens;
    if (!token?.accessToken) {
      throw new KickApiError('Kick is not connected', 401);
    }

    const expiresAt = token.expiresAt ? new Date(token.expiresAt).getTime() : 0;
    if (token.refreshToken && expiresAt && expiresAt - Date.now() < 90_000) {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: env.KICK_CLIENT_ID,
        client_secret: env.KICK_CLIENT_SECRET,
        refresh_token: token.refreshToken,
      });
      const refreshed = await this.requestToken(body);
      this.saveToken(refreshed);
      return this.store.get().kickTokens as KickTokenSet;
    }

    return token;
  }

  private async requestToken(body: URLSearchParams): Promise<KickTokenResponse> {
    const response = await fetch(`${KICK_AUTH_BASE}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });

    if (!response.ok) {
      throw new KickApiError(`Kick OAuth request failed: ${response.status}`, response.status, await safeJson(response));
    }

    return (await response.json()) as KickTokenResponse;
  }

  private saveToken(token: KickTokenResponse) {
    this.store.update((draft) => {
      draft.kickTokens = {
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: tokenExpiresAt(token.expires_in),
        scope: token.scope,
        tokenType: token.token_type,
      };
      draft.kick.hasUserToken = true;
      draft.kick.tokenExpiresAt = draft.kickTokens.expiresAt;
      draft.kick.scopes = draft.kickTokens.scope;
    });
  }

  private async getPublicKey(): Promise<string> {
    if (this.publicKeyCache) return this.publicKeyCache;

    const response = await fetch(`${KICK_API_BASE}/public-key`);
    if (!response.ok) {
      throw new KickApiError(`Kick public key request failed: ${response.status}`, response.status);
    }

    const text = await response.text();
    const parsed = tryParseJson(text);
    const publicKey = typeof parsed === 'object' && parsed
      ? readNestedPublicKey(parsed as Record<string, unknown>)
      : undefined;

    this.publicKeyCache = publicKey ?? text;
    return this.publicKeyCache;
  }
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return await response.text();
  }
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function readNestedPublicKey(value: Record<string, unknown>): string | undefined {
  const data = value.data;
  if (data && typeof data === 'object') {
    const publicKey = (data as Record<string, unknown>).public_key;
    if (typeof publicKey === 'string') return publicKey;
  }

  const direct = value.public_key;
  return typeof direct === 'string' ? direct : undefined;
}
