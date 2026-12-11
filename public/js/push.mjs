// Asking for browser notifications: the site asks first in its own words, and only after
// a yes does the browser show its permission prompt.

import { api } from './api.mjs';
import { state, dialog, h, toast } from './app.mjs';

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!state.config?.vapid_public_key;

const keyBytes = b64 => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4)), c => c.charCodeAt(0));

export async function subscribe(postId = null) {
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') { toast('Notifications are off in this browser. You can turn them on in its site settings'); return false; }
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: keyBytes(state.config.vapid_public_key),
  });
  await api('POST', '/api/push/subscribe', { subscription: sub.toJSON(), post_id: postId });
  toast('Notifications are on');
  return true;
}

// Called after a post is sent. Resolves when the person answered.
export function offerNotifications(postId) {
  return new Promise(resolve => {
    if (!supported() || Notification.permission === 'denied') return resolve(false);
    const anonymous = !state.me?.user;
    const yes = h('button.btn.btn-primary', { type: 'button' }, 'Yes, notify me');
    const d = dialog(
      h('h2', {}, 'Get notified when this changes?'),
      h('p.muted', {}, anonymous
        ? 'This browser shows a notification when a contributor replies, changes the status or publishes your post.'
        : 'This browser shows a notification when someone comments, the status changes or a fix is linked. The bell on the site shows the same news.'),
      h('div.actions', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, 'No, thanks'), yes));
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      try { await subscribe(anonymous ? postId : null); } catch (e) { toast(e.message || 'Notifications could not be turned on', true); }
      d.close();
    });
    d.addEventListener('close', () => resolve(true));
  });
}

export { supported as pushSupported };
