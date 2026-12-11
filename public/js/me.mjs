// Your account: your posts, connected accounts, notifications and deleting the account.

import { api } from './api.mjs';
import { boot, state, h, $, icon, avatar, roleLabel, timeEl, kindLabel, toast, signInDialog, confirmDialog, statusBar } from './app.mjs';
import { subscribe, pushSupported } from './push.mjs';

const app = $('#app');

async function start() {
  await boot();
  const me = state.me;
  if (!me.user) {
    app.replaceChildren(h('div.empty', {}, h('h1', { style: 'margin-bottom:12px' }, 'Your account'), h('p', {}, 'Sign in to see your posts and settings.'),
      h('button.btn.btn-primary', { type: 'button', onclick: () => signInDialog() }, 'Sign in')));
    return;
  }
  const link = new URLSearchParams(location.search).get('link');
  if (link === 'done') toast('Account connected');
  if (link === 'taken') toast('That account is already connected to someone else', true);

  const { posts } = await api('GET', '/api/posts?scope=mine&sort=new');
  const has = p => me.identities.some(i => i.provider === p);
  const accounts = h('section.box', {}, h('h2', {}, 'Connected accounts'),
    ...me.identities.map(i => h('div', {}, icon(i.provider === 'github' ? 'github' : 'discord'), ' ', i.provider === 'github' ? 'GitHub' : i.provider === 'discord' ? 'Discord' : 'Local test', i.handle ? h('span.muted', {}, ` @${i.handle}`) : null)),
    ...['discord', 'github'].filter(p => me.providers.includes(p) && !has(p)).map(p =>
      h('a.btn.btn-sm', { href: `/api/auth/${p}?link=1&return=/me` }, `Connect ${p === 'github' ? 'GitHub' : 'Discord'}`)));

  const notif = h('section.box', {}, h('h2', {}, 'Notifications'),
    h('p.muted.small', { style: 'margin:0' }, 'The bell shows news on posts you wrote, commented on or voted up. This browser can also show them as notifications.'),
    pushSupported()
      ? (Notification.permission === 'granted'
        ? h('p.small', { style: 'margin:0' }, 'This browser shows notifications.')
        : h('button.btn.btn-sm', { type: 'button', onclick: () => subscribe().then(start) }, 'Turn on browser notifications'))
      : h('p.small.muted', { style: 'margin:0' }, 'This browser cannot show notifications from the site.'));

  const danger = h('section.box', {}, h('h2', {}, 'Delete your account'),
    h('p.muted.small', { style: 'margin:0' }, 'Your votes are removed. Your posts and comments stay without your name; delete them first if you want them gone.'),
    h('button.btn.btn-sm.btn-danger', { type: 'button', onclick: async () => {
      if (!await confirmDialog('Delete your account?', 'This cannot be undone.', 'Delete account')) return;
      await api('DELETE', '/api/me'); location.href = '/';
    } }, 'Delete account'));

  const list = posts.length
    ? h('ol.list', {}, ...posts.map(p => h('li.item', { style: 'grid-template-columns:1fr' }, h('div.item-main', {},
      h('a.item-title', { href: `/p/${p.id}` }, p.title),
      h('div.meta', {}, h('span', {}, kindLabel(p.kind)), p.visibility === 'unlisted' ? h('span', {}, icon('lock'), 'Unlisted') : null, h('span', {}, timeEl(p.created_at))),
      statusBar(p)))))
    : h('div.empty', {}, h('p', {}, 'You have not posted anything yet.'), h('a.btn.btn-primary', { href: '/new' }, icon('plus'), 'New post'));

  app.replaceChildren(
    h('section.page-head', {}, h('div', { style: 'display:flex;align-items:center;gap:16px' }, avatar(me.user, 'lg'),
      h('div', {}, h('h1', { style: 'font-size:var(--step-2)' }, me.user.name), roleLabel(me.user.role) ? h('div.role', {}, roleLabel(me.user.role)) : null))),
    h('div.post-grid', { style: 'padding-top:0' },
      h('div', {}, h('h2', { style: 'margin-bottom:12px' }, 'Your posts'), list),
      h('aside.side', {}, accounts, notif, danger)));
}

start().catch(e => app.replaceChildren(h('p.empty', {}, e.message)));
