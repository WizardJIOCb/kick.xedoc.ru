import type { DashboardState, FreeModelInfo, BotSettings } from '../shared/types';

const TOKEN_KEY = 'wizard-kick-admin-token';

export function getAdminToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setAdminToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  const token = getAdminToken();
  if (token) headers.set('X-Admin-Token', token);

  const response = await fetch(path, {
    ...init,
    headers,
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${response.status}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

export const apiClient = {
  dashboard: () => api<DashboardState>('/api/dashboard'),
  models: () => api<FreeModelInfo[]>('/api/openrouter/free-models'),
  saveSettings: (settings: Partial<BotSettings>) => api<BotSettings>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(settings),
  }),
  testAi: (model: string) => api<{ text: string; model: string; attempts: string[] }>('/api/openrouter/test', {
    method: 'POST',
    body: JSON.stringify({ model }),
  }),
  simulate: (content: string, username = 'testviewer') => api<DashboardState>('/api/dev/simulate-chat', {
    method: 'POST',
    body: JSON.stringify({ username, content }),
  }),
  sendMessage: (content: string) => api<{ ok: true }>('/api/kick/send-message', {
    method: 'POST',
    body: JSON.stringify({ content }),
  }),
  syncSubscriptions: () => api<unknown>('/api/kick/subscriptions/sync', { method: 'POST' }),
  deleteMessage: (messageId: string) => api<{ ok: true }>(`/api/kick/messages/${encodeURIComponent(messageId)}/delete`, {
    method: 'POST',
  }),
};
