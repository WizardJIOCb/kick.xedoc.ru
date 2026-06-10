import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import { z } from 'zod';

function loadDotenv() {
  const candidate = resolve(process.cwd(), '.env');
  if (existsSync(candidate)) {
    config({ path: candidate });
    return;
  }

  const example = resolve(process.cwd(), '.env.example');
  if (existsSync(example)) {
    config({ path: example });
  }
}

function parseEnvFileValue(path: string, key: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([^=]+)=(.*)$/);
    if (!match) continue;
    if (match[1].trim() !== key) continue;
    return match[2].trim().replace(/^["']|["']$/g, '');
  }

  return undefined;
}

function normalizeBoolean(value: string | undefined, fallback = false): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

loadDotenv();

if (!process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_SOURCE_ENV) {
  const importedKey = parseEnvFileValue(process.env.OPENROUTER_SOURCE_ENV, 'OPENROUTER_API_KEY');
  if (importedKey) {
    process.env.OPENROUTER_API_KEY = importedKey;
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3030),
  HOST: z.string().default('0.0.0.0'),
  PUBLIC_BASE_URL: z.string().url().default('https://kick.xedoc.ru'),
  FRONTEND_ORIGIN: z.string().default('http://localhost:5177'),
  OPENROUTER_API_KEY: z.string().default(''),
  OPENROUTER_SOURCE_ENV: z.string().default(''),
  OPENROUTER_SITE_URL: z.string().url().default('https://kick.xedoc.ru'),
  OPENROUTER_APP_TITLE: z.string().default('Wizard Kick Bot'),
  KICK_CLIENT_ID: z.string().default(''),
  KICK_CLIENT_SECRET: z.string().default(''),
  KICK_REDIRECT_URI: z.string().url().default('https://kick.xedoc.ru/auth/kick/callback'),
  KICK_SCOPES: z.string().default('user:read channel:read channel:write chat:write events:subscribe moderation:ban moderation:chat_message:manage channel:rewards:read channel:rewards:write kicks:read'),
  KICK_SKIP_SIGNATURE_VERIFY: z.string().default('false'),
  KICK_WEBHOOK_TIME_TOLERANCE_SECONDS: z.coerce.number().int().positive().default(600),
  ADMIN_TOKEN: z.string().default(''),
  DATA_DIR: z.string().default('./data'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  KICK_SKIP_SIGNATURE_VERIFY: normalizeBoolean(parsed.data.KICK_SKIP_SIGNATURE_VERIFY),
  adminAuthEnabled: parsed.data.ADMIN_TOKEN.length >= 20 && parsed.data.ADMIN_TOKEN !== 'change-this-long-random-token',
};
