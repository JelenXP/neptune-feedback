// A record of what moderators did, for developers.

import { now } from './util.mjs';

export async function audit(env, user, action, target, detail = null) {
  await env.DB.prepare('INSERT INTO audit(user_id, action, target, detail, at) VALUES (?, ?, ?, ?, ?)')
    .bind(user?.id || null, action, target, detail, now()).run();
}
