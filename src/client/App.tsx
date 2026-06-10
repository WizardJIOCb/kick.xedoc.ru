import { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Bot,
  CheckCircle2,
  Copy,
  Link as LinkIcon,
  MessageSquare,
  Play,
  Radio,
  RefreshCw,
  Save,
  Send,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  WandSparkles,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import type { BotMode, BotSettings, ChatMessageRecord, DashboardState, FreeModelInfo } from '../shared/types';
import { apiClient, getAdminToken, setAdminToken } from './api';

function cx(...items: Array<string | false | null | undefined>) {
  return items.filter(Boolean).join(' ');
}

function shortTime(value: string) {
  return new Intl.DateTimeFormat('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(value));
}

function splitLines(value: string): string[] {
  return value.split('\n').map((item) => item.trim()).filter(Boolean);
}

function joinLines(value: string[]): string {
  return value.join('\n');
}

export function App() {
  if (location.pathname.startsWith('/overlay/chat')) return <ChatOverlay />;
  if (location.pathname.startsWith('/overlay/alerts')) return <AlertsOverlay />;
  return <ControlRoom />;
}

function ControlRoom() {
  const [dashboard, setDashboard] = useState<DashboardState | null>(null);
  const [settings, setSettings] = useState<BotSettings | null>(null);
  const [models, setModels] = useState<FreeModelInfo[]>([]);
  const [tokenInput, setTokenInput] = useState(getAdminToken());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [composer, setComposer] = useState('');
  const [simMessage, setSimMessage] = useState('!ai придумай приветствие для зрителей');

  const load = async () => {
    try {
      const data = await apiClient.dashboard();
      setDashboard(data);
      setSettings(data.settings);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки');
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    apiClient.models().then(setModels).catch(() => undefined);
  }, []);

  const save = async () => {
    if (!settings) return;
    setBusy('save');
    try {
      await apiClient.saveSettings(settings);
      await load();
    } finally {
      setBusy('');
    }
  };

  const testAi = async () => {
    if (!settings) return;
    setBusy('ai');
    try {
      const result = await apiClient.testAi(settings.model);
      setComposer(result.text);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI test failed');
    } finally {
      setBusy('');
    }
  };

  const simulate = async () => {
    setBusy('simulate');
    try {
      const data = await apiClient.simulate(simMessage);
      setDashboard(data);
      setSettings(data.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed');
    } finally {
      setBusy('');
    }
  };

  const sendMessage = async () => {
    if (!composer.trim()) return;
    setBusy('send');
    try {
      await apiClient.sendMessage(composer);
      setComposer('');
      await load();
    } finally {
      setBusy('');
    }
  };

  const authNeeded = error === 'ADMIN_TOKEN_REQUIRED';

  if (authNeeded) {
    return (
      <main className="auth-screen">
        <section className="auth-panel">
          <div className="brand-lock">
            <Shield size={24} />
            <span>Wizard Control</span>
          </div>
          <label>
            Admin token
            <input value={tokenInput} onChange={(event) => setTokenInput(event.target.value)} type="password" />
          </label>
          <button
            className="primary"
            onClick={() => {
              setAdminToken(tokenInput);
              void load();
            }}
          >
            <CheckCircle2 size={18} />
            Войти
          </button>
        </section>
      </main>
    );
  }

  if (!dashboard || !settings) {
    return <main className="loading">Загружаю пульт...</main>;
  }

  return (
    <main className="control-room">
      <header className="topbar">
        <div>
          <p className="eyebrow">Kick bot control</p>
          <h1>Wizard Control Room</h1>
        </div>
        <div className="status-strip">
          <StatusPill ok={dashboard.env.openRouterReady} good="OpenRouter" bad="OpenRouter key" />
          <StatusPill ok={dashboard.env.kickAppReady} good="Kick app" bad="Kick app" />
          <StatusPill ok={dashboard.kick.hasUserToken} good="OAuth" bad="OAuth" />
          <StatusPill ok={Boolean(dashboard.kick.isLive)} good="Live" bad="Offline" />
        </div>
      </header>

      {error && error !== 'ADMIN_TOKEN_REQUIRED' && <div className="error-line">{error}</div>}

      <section className="ops-grid">
        <div className="panel connection-panel">
          <div className="panel-title">
            <Radio size={18} />
            <h2>Подключение</h2>
          </div>
          <div className="connection-actions">
            <a className="button primary" href="/auth/kick">
              <Wifi size={18} />
              Kick OAuth
            </a>
            <button onClick={() => apiClient.syncSubscriptions().then(load).catch((err) => setError(String(err)))} disabled={!dashboard.kick.hasUserToken}>
              <RefreshCw size={18} />
              События
            </button>
            <button onClick={testAi} disabled={busy === 'ai'}>
              <Sparkles size={18} />
              AI test
            </button>
          </div>
          <dl className="endpoint-list">
            <div>
              <dt>Webhook</dt>
              <dd>{dashboard.env.webhookUrl}</dd>
            </div>
            <div>
              <dt>Callback</dt>
              <dd>{dashboard.env.callbackUrl}</dd>
            </div>
          </dl>
        </div>

        <div className="panel ai-panel">
          <div className="panel-title">
            <WandSparkles size={18} />
            <h2>AI режим</h2>
          </div>
          <div className="switch-row">
            <button className={cx('toggle', settings.aiEnabled && 'on')} onClick={() => setSettings({ ...settings, aiEnabled: !settings.aiEnabled })}>
              {settings.aiEnabled ? <Wifi size={18} /> : <WifiOff size={18} />}
              {settings.aiEnabled ? 'Включен' : 'Выключен'}
            </button>
            <select value={settings.botMode} onChange={(event) => setSettings({ ...settings, botMode: event.target.value as BotMode })}>
              <option value="commands">Только команды</option>
              <option value="mentions">Команды и упоминания</option>
              <option value="auto">Автоответы</option>
              <option value="off">Тихий режим</option>
            </select>
          </div>
          <label>
            Модель
            <select value={settings.model} onChange={(event) => setSettings({ ...settings, model: event.target.value })}>
              <option value={settings.model}>{settings.model}</option>
              {models.map((model) => (
                <option key={model.id} value={model.id}>{model.name}</option>
              ))}
            </select>
          </label>
          <label>
            Триггеры
            <textarea value={joinLines(settings.triggerWords)} onChange={(event) => setSettings({ ...settings, triggerWords: splitLines(event.target.value) })} />
          </label>
        </div>

        <div className="panel simulate-panel">
          <div className="panel-title">
            <Zap size={18} />
            <h2>Проверка</h2>
          </div>
          <textarea value={simMessage} onChange={(event) => setSimMessage(event.target.value)} />
          <button className="primary" onClick={simulate} disabled={busy === 'simulate'}>
            <Play size={18} />
            Симулировать чат
          </button>
        </div>
      </section>

      <section className="main-grid">
        <ChatPanel messages={dashboard.chat} onDelete={(id) => apiClient.deleteMessage(id).then(load).catch((err) => setError(String(err)))} />

        <aside className="side-stack">
          <div className="panel composer-panel">
            <div className="panel-title">
              <Send size={18} />
              <h2>Сообщение</h2>
            </div>
            <textarea value={composer} onChange={(event) => setComposer(event.target.value)} maxLength={500} />
            <button className="primary" onClick={sendMessage} disabled={!composer.trim() || busy === 'send'}>
              <Send size={18} />
              Отправить
            </button>
          </div>

          <ModerationPanel dashboard={dashboard} />
          <EventsPanel dashboard={dashboard} />
        </aside>
      </section>

      <section className="settings-grid">
        <div className="panel">
          <div className="panel-title">
            <Settings size={18} />
            <h2>Настройки бота</h2>
          </div>
          <div className="form-grid">
            <label>
              Канал
              <input value={settings.channelSlug} onChange={(event) => setSettings({ ...settings, channelSlug: event.target.value })} />
            </label>
            <label>
              Broadcaster ID
              <input value={settings.broadcasterUserId ?? ''} onChange={(event) => setSettings({ ...settings, broadcasterUserId: Number(event.target.value) || undefined })} />
            </label>
            <label>
              Prefix
              <input value={settings.commandPrefix} onChange={(event) => setSettings({ ...settings, commandPrefix: event.target.value.slice(0, 3) })} />
            </label>
            <label>
              Cooldown, сек
              <input type="number" value={settings.cooldownSeconds} onChange={(event) => setSettings({ ...settings, cooldownSeconds: Number(event.target.value) })} />
            </label>
          </div>
          <label>
            Персона
            <textarea className="persona" value={settings.persona} onChange={(event) => setSettings({ ...settings, persona: event.target.value })} />
          </label>
          <label>
            Запрещенные слова
            <textarea value={joinLines(settings.bannedWords)} onChange={(event) => setSettings({ ...settings, bannedWords: splitLines(event.target.value) })} />
          </label>
          <div className="check-row">
            <label><input type="checkbox" checked={settings.blockLinks} onChange={(event) => setSettings({ ...settings, blockLinks: event.target.checked })} /> Links</label>
            <label><input type="checkbox" checked={settings.blockCaps} onChange={(event) => setSettings({ ...settings, blockCaps: event.target.checked })} /> Caps</label>
            <label><input type="checkbox" checked={settings.autoDeleteHighRisk} onChange={(event) => setSettings({ ...settings, autoDeleteHighRisk: event.target.checked })} /> Auto delete</label>
          </div>
          <button className="primary" onClick={save} disabled={busy === 'save'}>
            <Save size={18} />
            Сохранить
          </button>
        </div>

        <div className="panel overlay-panel">
          <div className="panel-title">
            <LinkIcon size={18} />
            <h2>OBS overlay</h2>
          </div>
          <OverlayLink path="/overlay/chat" />
          <OverlayLink path="/overlay/alerts" />
        </div>
      </section>
    </main>
  );
}

function StatusPill({ ok, good, bad }: { ok: boolean; good: string; bad: string }) {
  return <span className={cx('status-pill', ok ? 'ok' : 'bad')}>{ok ? good : bad}</span>;
}

function ChatPanel({ messages, onDelete }: { messages: ChatMessageRecord[]; onDelete: (messageId: string) => void }) {
  return (
    <section className="panel chat-panel">
      <div className="panel-title">
        <MessageSquare size={18} />
        <h2>Чат</h2>
      </div>
      <div className="chat-list">
        {messages.slice().reverse().map((message) => (
          <article key={message.id} className={cx('chat-row', message.kind, message.deleted && 'deleted')}>
            <div className="chat-meta">
              <span className="time">{shortTime(message.createdAt)}</span>
              <span className="name" style={{ color: message.sender.color }}>{message.sender.username}</span>
              {message.dryRun && <span className="dry">dry</span>}
              {message.aiModel && <span className="model-tag">{message.aiModel}</span>}
            </div>
            <p>{message.content}</p>
            {message.platformMessageId && !message.deleted && (
              <button className="icon-button" title="Удалить" onClick={() => onDelete(message.platformMessageId as string)}>
                <Trash2 size={16} />
              </button>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

function ModerationPanel({ dashboard }: { dashboard: DashboardState }) {
  return (
    <div className="panel mod-panel">
      <div className="panel-title">
        <Shield size={18} />
        <h2>Модерация</h2>
      </div>
      <div className="mod-list">
        {dashboard.moderation.slice(-6).reverse().map((item) => (
          <article key={item.id} className="mod-row">
            <div>
              <strong>{item.username}</strong>
              <p>{item.content}</p>
              <span>{item.reasons.join(', ')} | {Math.round(item.score * 100)}%</span>
            </div>
            <span className={cx('action-chip', item.action)}>{item.action}</span>
          </article>
        ))}
        {!dashboard.moderation.length && <p className="muted">Очередь чистая</p>}
      </div>
    </div>
  );
}

function EventsPanel({ dashboard }: { dashboard: DashboardState }) {
  return (
    <div className="panel event-panel">
      <div className="panel-title">
        <Radio size={18} />
        <h2>События</h2>
      </div>
      <div className="event-list">
        {dashboard.events.slice(-8).reverse().map((event) => (
          <article key={event.id}>
            <span>{shortTime(event.createdAt)}</span>
            <strong>{event.title}</strong>
            {event.subtitle && <p>{event.subtitle}</p>}
          </article>
        ))}
      </div>
    </div>
  );
}

function OverlayLink({ path }: { path: string }) {
  const absolute = `${location.origin}${path}`;
  return (
    <div className="overlay-link">
      <code>{absolute}</code>
      <button className="icon-button" onClick={() => navigator.clipboard.writeText(absolute)} title="Скопировать">
        <Copy size={16} />
      </button>
    </div>
  );
}

function ChatOverlay() {
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);

  useEffect(() => {
    const load = () => fetch('/api/public/overlay-state').then((res) => res.json()).then((data) => setMessages(data.chat || []));
    void load();
    const timer = window.setInterval(load, 2000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <main className="obs-chat">
      {messages.slice(-8).map((message) => (
        <div key={message.id} className={cx('obs-message', message.kind)}>
          <strong>{message.sender.username}</strong>
          <span>{message.content}</span>
        </div>
      ))}
    </main>
  );
}

function AlertsOverlay() {
  const [events, setEvents] = useState<Array<{ id: string; title: string; subtitle?: string }>>([]);
  const latest = useMemo(() => events[events.length - 1], [events]);

  useEffect(() => {
    const load = () => fetch('/api/public/overlay-state').then((res) => res.json()).then((data) => setEvents(data.events || []));
    void load();
    const timer = window.setInterval(load, 2500);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <main className="obs-alert">
      {latest && (
        <div className="alert-box">
          <Sparkles size={28} />
          <strong>{latest.title}</strong>
          {latest.subtitle && <span>{latest.subtitle}</span>}
        </div>
      )}
    </main>
  );
}
