// The site's configuration: the defaults, with whatever developers saved in D1 on top.

import { DEFAULT_CONFIG, CONFIG_KEYS } from '../public/js/shared/defaults.mjs';
import { safeJson } from './util.mjs';

export async function loadConfig(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM config').all();
  const config = structuredClone(DEFAULT_CONFIG);
  for (const row of results) if (CONFIG_KEYS.includes(row.key)) config[row.key] = safeJson(row.value, config[row.key]);
  return config;
}

// What the pages need to draw forms, filters and the status bar.
export function publicConfig(env, config) {
  return {
    ...config,
    turnstile_site_key: env.TURNSTILE_SECRET ? env.TURNSTILE_SITE_KEY || null : null,
    vapid_public_key: env.VAPID_PUBLIC_KEY || null,
  };
}
