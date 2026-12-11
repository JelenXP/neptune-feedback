// What every page shares: the header (sign-in, the bell, New post), the status bar,
// votes, small DOM helpers and the toast.

import { api } from './api.mjs';
import { statusesFor, statusOf } from './shared/validate.mjs';

export const state = { me: null, config: null };

// ---------- DOM ----------
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// h('a.btn', { href }, 'text', child…). Strings become text nodes, never HTML.
export function h(tag, attrs = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

const ICONS = {
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  bug: '<path d="m8 2 1.88 1.88M14.12 3.88 16 2M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6M12 20v-9M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  idea: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5M9 18h6M10 22h4"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  eyeoff: '<path d="M10.7 5.1A10.7 10.7 0 0 1 22 12a13 13 0 0 1-1.7 2.7M6.6 6.6A13.5 13.5 0 0 0 2 12a10.7 10.7 0 0 0 16.4 5.4M14.1 14.2a3 3 0 0 1-4.2-4.2M2 2l20 20"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  pin: '<path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  pr: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7M6 9v12"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>',
  github: '<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65S8.93 17.38 9 18v4"/><path d="M9 18c-4.51 2-5-2-7-2"/>',
  discord: '<path d="M9 12h.01M15 12h.01M8.5 17c0 1-1.36 3-1.86 3-1.5 0-2.83-1.67-3.5-3 .67-6.67 2.5-10 5.5-10.5L9 8m6.5 9c0 1 1.36 3 1.86 3 1.5 0 2.83-1.67 3.5-3-.67-6.67-2.5-10-5.5-10.5L15 8M7 16.5c3.5 1 6.5 1 10 0M7 7.5c3.5-1 6.5-1 10 0"/>',
};
export const icon = (name, cls = '') => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', `i ${cls}`.trim());
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] || '';
  return s;
};
// The bars from the website's quality line, for "Fixed in".
const barsIcon = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<rect x="1.9" y="9" width="2.6" height="6" rx="1.3"/><rect x="6.4" y="6" width="2.6" height="12" rx="1.3"/><rect x="10.9" y="2" width="2.6" height="20" rx="1.3"/><rect x="15.4" y="6" width="2.6" height="12" rx="1.3"/><rect x="19.9" y="9" width="2.6" height="6" rx="1.3"/>';
  return s;
};

export function avatar(user, cls = '') {
  if (user?.avatar_url) return h(`img.avatar${cls ? `.${cls}` : ''}`, { src: user.avatar_url, alt: '', width: 32, height: 32, loading: 'lazy', referrerpolicy: 'no-referrer' });
  return h(`span.avatar${cls ? `.${cls}` : ''}`, { 'aria-hidden': 'true' }, (user?.name || '?').slice(0, 1).toUpperCase());
}

export const roleLabel = role => ({ contributor: 'Contributor', developer: 'Developer' }[role] || null);

// ---------- Time ----------
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
export function ago(ms) {
  const s = (ms - Date.now()) / 1000;
  const steps = [[60, 'second'], [60, 'minute'], [24, 'hour'], [7, 'day'], [4.35, 'week'], [12, 'month'], [Infinity, 'year']];
  let v = s;
  for (const [n, unit] of steps) {
    if (Math.abs(v) < n) return Math.abs(v) < 45 && unit === 'second' ? 'just now' : rtf.format(Math.round(v), unit);
    v /= n;
  }
}
export const fullDate = ms => new Date(ms).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
export const timeEl = ms => h('time', { datetime: new Date(ms).toISOString(), title: fullDate(ms) }, ago(ms));

// ---------- Labels ----------
export const categoryLabel = (post, config = state.config) =>
  post.category === 'other' && post.category_other ? post.category_other : config.categories.find(c => c.id === post.category)?.label || post.category;
export const platformLabel = (id, config = state.config) => config.platforms.find(p => p.id === id)?.label || id;
export const kindLabel = kind => (kind === 'bug' ? 'Bug' : 'Suggestion');

// ---------- The status bar ----------
// The open statuses are evenly spaced stops; the fill runs to the current one. A closed
// status fills the bar: coral when the work is done, grey when it ended another way.
export function statusBar(post, { large = false, config = state.config } = {}) {
  const all = statusesFor(config, post.kind);
  const open = all.filter(s => !s.closed);
  const status = statusOf(config, post.kind, post.status);
  const step = open.findIndex(s => s.id === status.id);
  const stops = open.length; // the last stop is the end of the bar, where closed statuses sit
  const pos = status.closed ? 100 : Math.round((Math.max(step, 0) / stops) * 100);
  const el = h(`div.seek${large ? '.lg' : ''}${status.closed ? (status.done ? '.done' : '.closed') : ''}`, {
    role: 'img', 'aria-label': `Status: ${status.label}${post.fixed_in ? ` in ${post.fixed_in}` : ''}`,
  });
  el.style.setProperty('--pos', `${pos}%`);
  const stopsEl = h('div.stops');
  for (let i = 1; i < stops; i++) { const dot = h('i'); dot.style.left = `${(i / stops) * 100}%`; stopsEl.append(dot); }
  el.append(h('div.track', {}, h('div.fill'), stopsEl, h('div.knob')));
  const next = !status.closed ? open[step + 1]?.label || all.find(s => s.done)?.label : null;
  let middle = h('span');
  if (status.done) {
    const text = post.fixed_in ? `${status.label} in ${post.fixed_in}` : status.label;
    middle = h('span.q', {}, barsIcon(), text,
      large ? h('span.q-shine', { 'aria-hidden': 'true' }, h('span.q-shine-in', {}, barsIcon(), text)) : null);
  }
  el.append(h('div.seek-times', {}, h('span.now', {}, status.label), middle, h('span', {}, next ? `Next: ${next}` : '')));
  return el;
}

// ---------- Votes ----------
export function voteWidget(post, { canVote, onChange } = {}) {
  const box = h('div.vote', { role: 'group', 'aria-label': 'Votes' });
  const score = h('span.score', { 'aria-live': 'polite' });
  const up = h('button', { type: 'button', 'aria-label': 'Vote up' }, icon('up'));
  const down = h('button', { type: 'button', 'aria-label': 'Vote down' }, icon('down'));
  const draw = () => {
    score.textContent = String(post.score);
    up.setAttribute('aria-pressed', String(post.my_vote === 1));
    down.setAttribute('aria-pressed', String(post.my_vote === -1));
    box.classList.toggle('up', post.my_vote === 1);
  };
  const cast = async value => {
    if (!state.me?.user) return signInDialog('Sign in to vote');
    if (!canVote) return;
    const next = post.my_vote === value ? 0 : value;
    const before = { score: post.score, my_vote: post.my_vote };
    post.score += next - post.my_vote;
    post.my_vote = next;
    draw();
    try { Object.assign(post, await api('POST', `/api/posts/${post.id}/vote`, { value: next })); draw(); onChange?.(post); }
    catch (e) { Object.assign(post, before); draw(); toast(e.message, true); }
  };
  up.addEventListener('click', () => cast(1));
  down.addEventListener('click', () => cast(-1));
  if (state.me?.user && canVote === false) { up.disabled = true; down.disabled = true; }
  box.append(up, score, down);
  draw();
  return box;
}

// ---------- Toast ----------
let toastTimer;
export function toast(text, error = false) {
  let el = $('#toast');
  if (!el) { el = h('div.toast', { id: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(el); }
  el.textContent = text;
  el.classList.toggle('error', error);
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), error ? 6000 : 3200);
}

// ---------- Dialogs ----------
export function dialog(...content) {
  const d = h('dialog', {}, ...content);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  document.body.append(d);
  d.showModal();
  return d;
}

export function confirmDialog(title, text, action = 'Delete') {
  return new Promise(resolve => {
    const ok = h('button.btn.btn-primary', { type: 'button' }, action);
    const d = dialog(h('h2', {}, title), h('p.muted', {}, text),
      h('div.actions', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, 'Cancel'), ok));
    ok.addEventListener('click', () => { resolve(true); d.close(); });
    d.addEventListener('close', () => resolve(false));
  });
}

export function signInDialog(title = 'Sign in') {
  const me = state.me || {};
  const back = encodeURIComponent(location.pathname + location.search);
  const buttons = h('div.signin-buttons');
  if (me.providers?.includes('discord')) buttons.append(h('a.btn', { href: `/api/auth/discord?return=${back}` }, icon('discord'), 'Continue with Discord'));
  if (me.providers?.includes('github')) buttons.append(h('a.btn', { href: `/api/auth/github?return=${back}` }, icon('github'), 'Continue with GitHub'));
  if (me.dev_login) {
    for (const role of ['user', 'contributor', 'developer']) {
      const name = { user: 'Test user', contributor: 'Test contributor', developer: 'Test developer' }[role];
      buttons.append(h('a.btn', { href: `/api/auth/dev?name=${encodeURIComponent(name)}&role=${role}&return=${back}` }, `Local: ${name}`));
    }
  }
  if (!buttons.children.length) buttons.append(h('p.muted', {}, 'Sign-in is not set up on this site yet.'));
  const d = dialog(h('h2', {}, title),
    h('p.muted', {}, 'Signed-in people post publicly, comment and vote. NepTune Feedback keeps only your name and picture, never your email.'),
    buttons,
    h('div.actions', {}, h('button.btn.btn-quiet', { type: 'button', onclick: () => d.close() }, 'Not now')));
}

// ---------- Header ----------
// The header holds the one way to start a post. Bugs and suggestions are switched
// above the list itself, so the header has no links of its own.
function header() {
  const nav = $('.nav');
  $('.nav-links', nav)?.remove();
  $('.brand', nav).style.marginRight = 'auto';
  const side = $('.nav-side', nav);
  side.replaceChildren();
  const me = state.me;
  if (me?.user) {
    side.append(bell(me.unread));
    side.append(userMenu(me));
  } else {
    side.append(h('button.btn.btn-quiet.btn-sm', { type: 'button', onclick: () => signInDialog() }, 'Sign in'));
  }
  if (!location.pathname.startsWith('/new')) side.append(h('a.btn.btn-primary.btn-new', { href: '/new' }, icon('plus'), h('span.new-label', {}, 'New post')));
  const onScroll = () => nav.classList.toggle('scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

function popup(button, build) {
  const wrap = h('div.menu-wrap', {}, button);
  let menu = null;
  const close = () => { menu?.remove(); menu = null; button.setAttribute('aria-expanded', 'false'); };
  button.setAttribute('aria-haspopup', 'true');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', async e => {
    e.stopPropagation();
    if (menu) return close();
    menu = h('div.menu', { role: 'menu' });
    wrap.append(menu);
    button.setAttribute('aria-expanded', 'true');
    await build(menu);
  });
  document.addEventListener('click', e => { if (menu && !wrap.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && menu) { close(); button.focus(); } });
  return wrap;
}

function bell(unread) {
  const btn = h('button.icon-btn', { type: 'button', 'aria-label': unread ? `Notifications, ${unread} new` : 'Notifications' }, icon('bell'));
  if (unread) btn.append(h('span.dot', { 'aria-hidden': 'true' }, unread > 9 ? '9+' : String(unread)));
  return popup(btn, async menu => {
    menu.classList.add('bell-list');
    menu.append(h('div.head', {}, h('strong', {}, 'Notifications')));
    try {
      const { notifications } = await api('GET', '/api/notifications');
      if (!notifications.length) menu.append(h('p.muted.small', { style: 'padding:8px 12px;margin:0' }, 'Nothing yet. Posts you write, comment on or vote up show their news here.'));
      for (const n of notifications) {
        menu.append(h(`a.bell-item${n.read_at ? '' : '.unread'}`, { href: `/p/${n.post_id}`, role: 'menuitem' }, n.text, h('small', {}, `${n.title} · ${ago(n.at)}`)));
      }
      if (unread) { await api('POST', '/api/notifications/read'); btn.querySelector('.dot')?.remove(); }
    } catch (e) { menu.append(h('p.small', {}, e.message)); }
  });
}

function userMenu(me) {
  const btn = h('button.icon-btn', { type: 'button', 'aria-label': `Account: ${me.user.name}` }, avatar(me.user));
  return popup(btn, menu => {
    menu.append(h('div.head', {}, h('strong', {}, me.user.name), roleLabel(me.user.role) ? h('div.role', {}, roleLabel(me.user.role)) : null));
    menu.append(h('a', { href: '/me', role: 'menuitem' }, 'Your posts and settings'));
    if (me.user.role === 'contributor' || me.user.role === 'developer') menu.append(h('a', { href: '/inbox', role: 'menuitem' }, 'Inbox'));
    menu.append(h('button', { type: 'button', role: 'menuitem', onclick: async () => { await api('POST', '/api/auth/logout'); location.reload(); } }, 'Sign out'));
  });
}

function footer() {
  const f = $('.footer .wrap');
  if (!f) return;
  f.replaceChildren(
    h('span', {}, 'NepTune Feedback, for bugs and ideas from the NepTune community'),
    h('nav', { 'aria-label': 'Elsewhere' },
      h('a', { href: 'https://justshivv.github.io/Opentune/' }, 'NepTune website'),
      h('a', { href: 'https://github.com/justshivv/Opentune' }, 'Source on GitHub')));
}

function signInMessage() {
  const p = new URLSearchParams(location.search).get('signin');
  if (p === 'failed') toast('Sign-in did not work. Try again', true);
  if (p === 'expired') toast('The sign-in took too long. Try again', true);
}

// Loads who is signed in and the site's settings, then draws the header.
export async function boot() {
  const { config, ...me } = await api('GET', '/api/boot');
  state.me = me;
  state.config = config;
  header();
  footer();
  signInMessage();
  return state;
}

export const isContributor = () => ['contributor', 'developer'].includes(state.me?.user?.role);
export const isDeveloper = () => state.me?.user?.role === 'developer';
