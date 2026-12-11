// The inbox: posts from people who were not signed in, and reports. Developers also get
// people and roles, the site's settings and the moderation log.

import { api } from './api.mjs';
import { boot, state, h, $, avatar, roleLabel, timeEl, kindLabel, toast, isContributor, isDeveloper, confirmDialog } from './app.mjs';

const app = $('#app');
const panel = h('div');

async function visitors() {
  const { anonymous } = await api('GET', '/api/inbox');
  if (!anonymous.length) return h('p.empty', {}, 'No new posts from visitors. Posts sent without signing in show up here first.');
  return h('ol.list', {}, ...anonymous.map(p => h('li.item', { style: 'grid-template-columns:1fr' }, h('div.item-main', {},
    h('a.item-title', { href: `/p/${p.id}` }, p.title),
    h('div.meta', {}, h('span', {}, kindLabel(p.kind)), h('span', {}, timeEl(p.created_at)), h('span', {}, `${p.comment_count} ${p.comment_count === 1 ? 'comment' : 'comments'}`)),
    h('div', { style: 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap' },
      h('a.btn.btn-sm', { href: `/p/${p.id}` }, 'View post'),
      h('button.btn.btn-sm', { type: 'button', onclick: async () => {
        try { await api('POST', `/api/posts/${p.id}/visibility`, { visibility: 'public' }); toast('The post is public'); show('visitors'); } catch (e) { toast(e.message, true); }
      } }, 'Make public'))))));
}

async function reports() {
  const { reports } = await api('GET', '/api/inbox');
  if (!reports.length) return h('p.empty', {}, 'No open reports.');
  return h('div', {}, ...reports.map(r => h('div.report', {},
    h('div', {}, h('strong', {}, r.target_type === 'post' ? 'Post' : 'Comment'), ' in ', h('a', { href: `/p/${r.post_id}${r.target_type === 'comment' ? `#c-${r.target_id}` : ''}` }, r.post_title || 'a deleted post')),
    r.excerpt ? h('blockquote.muted', { style: 'margin:0;padding-left:12px;border-left:3px solid var(--line-2)' }, r.excerpt) : null,
    h('div', {}, h('span.muted', {}, `${r.reporter || 'Someone'} says: `), r.reason),
    h('div.muted.small', {}, timeEl(r.created_at)),
    h('div.row', {},
      h('a.btn.btn-sm', { href: `/p/${r.post_id}${r.target_type === 'comment' ? `#c-${r.target_id}` : ''}` }, r.target_type === 'comment' ? 'View comment' : 'View post'),
      h('button.btn.btn-sm', { type: 'button', onclick: async () => { await api('POST', `/api/reports/${r.id}/resolve`); toast('Marked as handled'); show('reports'); } }, 'Mark as handled')))));
}

async function people(q = '') {
  const { users } = await api('GET', `/api/admin/users?q=${encodeURIComponent(q)}`);
  const search = h('input', { type: 'search', placeholder: 'Search by name or handle', value: q, 'aria-label': 'Search people' });
  let t;
  search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => { panel.replaceChildren(await people(search.value)); panel.querySelector('input')?.focus(); }, 300); });
  const rows = users.map(u => {
    const self = u.id === state.me.user.id;
    const role = h('select', { 'aria-label': `Role of ${u.name}`, disabled: self }, ...['user', 'contributor', 'developer'].map(r => h('option', { value: r, selected: r === u.role }, roleLabel(r) || 'User')));
    role.addEventListener('change', async () => {
      try { await api('POST', `/api/admin/users/${u.id}`, { role: role.value }); toast(`${u.name} is now ${roleLabel(role.value) || 'a user'}`); }
      catch (e) { toast(e.message, true); role.value = u.role; }
    });
    const block = h('button.btn.btn-sm', { type: 'button', disabled: self }, u.blocked_at ? 'Unblock' : 'Block');
    block.addEventListener('click', async () => {
      if (!u.blocked_at && !await confirmDialog(`Block ${u.name}?`, 'They can still read, but cannot post, comment, vote or report until you unblock them.', 'Block')) return;
      try {
        await api('POST', `/api/admin/users/${u.id}`, { blocked: !u.blocked_at });
        toast(u.blocked_at ? `${u.name} is unblocked` : `${u.name} is blocked`);
      } catch (e) { toast(e.message, true); }
      panel.replaceChildren(await people(search.value));
    });
    return h('tr', {},
      h('td', {}, h('div.who', {}, avatar(u), h('div', {}, h('div', {}, u.name, u.blocked_at ? h('span.tag', { style: 'margin-left:8px' }, 'Blocked') : null), h('div.muted', {}, u.accounts || '')))),
      h('td', {}, role, u.role_source === 'bootstrap' ? h('div.muted', {}, 'from the setup list') : null),
      h('td.muted', {}, `${u.posts} ${u.posts === 1 ? 'post' : 'posts'}, ${u.comments} ${u.comments === 1 ? 'comment' : 'comments'}`),
      h('td', {}, block));
  });
  return h('div', {}, h('div', { style: 'max-width:360px;margin-bottom:16px' }, search),
    h('div.table-wrap', {}, h('table.table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Person'), h('th', {}, 'Role'), h('th', {}, 'Activity'), h('th', {}, h('span.sr', {}, 'Block')))), h('tbody', {}, ...rows))));
}

const SETTINGS = {
  categories: 'Categories in the form and the filters. An entry with "kinds": ["suggestion"] shows only for suggestions.',
  platforms: 'Platforms and the questions each asks in bug reports. "sensitive": true shows the warning about public posts, "version": true checks the answer looks like v1.2.0.',
  statuses: 'Statuses for bugs and suggestions, in order. Open ones are the steps of the bar. "closed": true ends it, "done": true fills it in coral, "version" asks for a version, "duplicate" asks for the original.',
  forms: 'The fields of each form. Types: textarea, select, files, log.',
};

const GB = 1024 ** 3;
async function usage() {
  const s = await api('GET', '/api/admin/stats');
  const share = Math.min(100, (s.bytes / s.r2.caps.bytes) * 100);
  const n = x => x.toLocaleString('en');
  const bar = h('div.track', { style: 'margin:8px 0' }, h('div.fill', { style: `width:${share.toFixed(1)}%` }));
  return h('section.box', { style: 'max-width:820px;margin-bottom:24px' },
    h('h2', {}, 'Storage'),
    h('div', {}, `${(s.bytes / GB).toFixed(2)} GB of ${(s.r2.caps.bytes / GB).toFixed(0)} GB in ${s.files} files`, bar),
    h('p.muted.small', { style: 'margin:0' }, `This month (${s.r2.month}): ${n(s.r2.writes)} of ${n(s.r2.caps.write)} uploads, ${n(s.r2.reads)} of ${n(s.r2.caps.read)} file views. `,
      'Past a cap, uploads or files stop until the next month, so the free plan is never exceeded.'),
    h('p.muted.small', { style: 'margin:0' }, s.retention_days
      ? `Files of posts closed more than ${s.retention_days} days ago are deleted automatically.`
      : 'Files are kept forever. Set ATTACHMENT_RETENTION_DAYS in wrangler.jsonc to delete files of posts closed long ago.'),
    h('p.muted.small', { style: 'margin:0' }, `${s.posts} posts, ${s.users} accounts`));
}

async function settings(key = 'categories') {
  const { config } = await api('GET', '/api/admin/config');
  const pick = h('select', { 'aria-label': 'Setting' }, ...Object.keys(SETTINGS).map(k => h('option', { value: k, selected: k === key }, k[0].toUpperCase() + k.slice(1))));
  pick.addEventListener('change', async () => panel.replaceChildren(await settings(pick.value)));
  const ta = h('textarea.json', { spellcheck: 'false', 'aria-label': `${key} as JSON` });
  ta.value = JSON.stringify(config[key], null, 2);
  const save = h('button.btn.btn-primary', { type: 'button' }, 'Save');
  save.addEventListener('click', async () => {
    let value;
    try { value = JSON.parse(ta.value); } catch (e) { return toast(`The JSON has an error: ${e.message}`, true); }
    try { await api('PUT', `/api/admin/config/${key}`, { value }); toast('Saved. New posts use it now'); } catch (e) { toast(e.message, true); }
  });
  const reset = h('button.btn', { type: 'button' }, 'Back to the defaults');
  reset.addEventListener('click', async () => {
    if (!await confirmDialog(`Reset ${key}?`, 'Your changes to this setting are replaced by the built-in defaults.', 'Reset')) return;
    await api('PUT', `/api/admin/config/${key}`, { reset: true });
    toast('Reset to the defaults');
    panel.replaceChildren(await settings(key));
  });
  return h('div', { style: 'display:grid;gap:12px;max-width:820px' },
    await usage(),
    h('div', { style: 'max-width:240px' }, pick), h('p.muted', { style: 'margin:0' }, SETTINGS[key]), ta,
    h('div', { style: 'display:flex;gap:8px' }, save, reset));
}

// Each logged action as a short sentence: who did what, and to which post, comment or person.
const ACTIONS = {
  'post.publish': 'made public', 'post.unlist': 'made unlisted', 'post.hide': 'hid', 'post.unhide': 'showed again',
  'post.delete': 'deleted', 'post.meta': 'changed',
  'comment.hide': 'hid a comment', 'comment.unhide': 'showed a comment again', 'comment.delete': 'deleted a comment',
  'user.role': 'changed the role of', 'user.block': 'blocked', 'user.unblock': 'unblocked',
  'config.save': 'saved the settings for', 'config.reset': 'reset the settings for',
};
const plain = md => String(md || '').replace(/[*_`#>~]+/g, '').replace(/\s+/g, ' ').trim();
const categoryLabel = id => state.config?.categories?.find(c => c.id === id)?.label || id;

function logObject(e) {
  const post = (text, extra) => h('span', {}, h('a', { href: `/p/${e.target}` }, text || 'a post'), extra ? h('span.muted', {}, ` · ${extra}`) : null);
  if (e.action === 'post.meta') {
    let d = {};
    try { d = JSON.parse(e.detail || '{}'); } catch {}
    const what = [d.category ? `category to ${categoryLabel(d.category)}` : null, d.renamed || d.title && !d.category ? `title to “${d.renamed || d.title}”` : null].filter(Boolean).join(', ');
    return post(d.renamed ? null : d.title, what || null);
  }
  if (e.action === 'post.delete') return h('span', {}, e.detail || 'a post');
  if (e.action.startsWith('post.')) return post(e.detail);
  if (e.action.startsWith('comment.')) return h('span.muted', {}, `“${plain(e.detail).slice(0, 120)}”`);
  if (e.action === 'user.role') {
    const [name, change] = String(e.detail || '').split(': ');
    return h('span', {}, name, change ? h('span.muted', {}, ` · ${change.split(' → ').map(r => roleLabel(r) || 'User').join(' → ')}`) : null);
  }
  if (e.action.startsWith('config.')) return h('span', {}, { categories: 'Categories', statuses: 'Statuses', forms: 'Forms' }[e.target] || e.target);
  return h('span', {}, e.detail || e.target || '');
}

async function log() {
  const { entries } = await api('GET', '/api/admin/audit');
  if (!entries.length) return h('p.empty', {}, 'Nothing yet. Hiding, publishing, deleting, roles and blocks are recorded here.');
  return h('div.table-wrap', {}, h('table.table.log', {}, h('tbody', {}, ...entries.map(e => h('tr', {},
    h('td.muted', {}, timeEl(e.at)),
    h('td', {}, h('strong', {}, e.name || 'Someone'), ' ', ACTIONS[e.action] || e.action, ' ', logObject(e)))))));
}

const TABS = [['visitors', 'From visitors', visitors], ['reports', 'Reports', reports]];
const DEV_TABS = [['people', 'People and roles', () => people()], ['settings', 'Settings', () => settings()], ['log', 'Moderation log', log]];

let tabs;
async function show(name) {
  for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  const all = [...TABS, ...(isDeveloper() ? DEV_TABS : [])];
  const tab = all.find(t => t[0] === name) || all[0];
  if (location.hash) history.replaceState(null, '', '/inbox');
  panel.replaceChildren(h('p.muted', {}, 'Loading…'));
  try { panel.replaceChildren(await tab[2]()); } catch (e) { panel.replaceChildren(h('p', {}, e.message)); }
}

async function start() {
  await boot();
  if (!isContributor()) {
    app.replaceChildren(h('div.empty', {}, h('h1', { style: 'margin-bottom:12px' }, 'Inbox'), h('p', {}, 'The inbox is for NepTune contributors and developers.'), h('a.btn', { href: '/' }, 'See all posts')));
    return;
  }
  const all = [...TABS, ...(isDeveloper() ? DEV_TABS : [])];
  tabs = h('div.tabs', { role: 'tablist' }, ...all.map(([k, label]) => h('button', { type: 'button', role: 'tab', dataset: { tab: k }, onclick: () => show(k) }, label)));
  const lede = isDeveloper()
    ? 'Posts sent without signing in, reports from the community, and the people, settings and log of the site.'
    : 'Posts sent without signing in and reports from the community. Make a post public or mark a report as handled.';
  app.replaceChildren(h('section.page-head', {}, h('h1', {}, 'Inbox'), h('p', {}, lede)), tabs, panel);
  show(location.hash.slice(1) || 'visitors');
}

start().catch(e => app.replaceChildren(h('p.empty', {}, e.message)));
