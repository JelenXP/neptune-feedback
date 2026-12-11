// The front page: every public post, with filters kept in the address.

import { api } from './api.mjs';
import { boot, state, h, $, icon, statusBar, voteWidget, timeEl, categoryLabel, platformLabel, kindLabel, toast } from './app.mjs';
import { statusesFor, categoriesFor } from './shared/validate.mjs';

const app = $('#app');
const params = new URLSearchParams(location.search);
const filters = {
  kind: ['bug', 'suggestion'].includes(params.get('kind')) ? params.get('kind') : '',
  q: params.get('q') || '',
  status: params.get('status') || '',
  category: params.get('category') || '',
  platform: params.get('platform') || '',
  sort: params.get('sort') || 'top',
  closed: params.get('closed') === '1',
};
let cursor = null;
let loading = false;
let drawn = false;
let pillAt = null;

// The pressed tab's white pill slides to the new tab instead of jumping.
function placePill(seg) {
  const pill = h('span.seg-pill', { 'aria-hidden': 'true' });
  seg.prepend(pill);
  seg.classList.add('has-pill');
  const b = seg.querySelector('[aria-pressed="true"]');
  const to = { x: b.offsetLeft, w: b.offsetWidth };
  pill.style.transform = `translateX(${to.x}px)`;
  pill.style.width = `${to.w}px`;
  if (pillAt && pillAt.x !== to.x && matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    pill.animate([{ transform: `translateX(${pillAt.x}px)`, width: `${pillAt.w}px` }, { transform: `translateX(${to.x}px)`, width: `${to.w}px` }],
      { duration: 450, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
  }
  pillAt = to;
}

const listEl = h('ol.list', { 'aria-live': 'polite' });
const moreEl = h('div.more-row');

// Filters stay out of the address: it reads just the site's address whatever is picked.
// A link with ?kind=bug and the like still opens with those filters, then the address is cleaned.
function syncUrl() {
  if (location.search) history.replaceState(null, '', '/');
}

function row(post) {
  const meta = h('div.meta', {},
    h('span', {}, icon(post.kind === 'bug' ? 'bug' : 'idea'), kindLabel(post.kind)),
    h('span', {}, categoryLabel(post)),
    h('span', {}, post.platforms.map(p => platformLabel(p)).join(', ')),
    h('span', {}, icon('chat'), String(post.comment_count), h('span.sr', {}, ' comments')),
    h('span', {}, post.author ? post.author.name : 'Anonymous', ' ', timeEl(post.created_at)));
  return h('li.item', {},
    voteWidget(post, { canVote: !!state.me?.user && !state.me.user.blocked }),
    h('div.item-main', {},
      h('a.item-title', { href: `/p/${post.id}` }, post.title),
      meta,
      statusBar(post)));
}

function emptyState() {
  const filtered = filters.q || filters.status || filters.category || filters.platform;
  return h('div.empty', {},
    h('p', {}, filtered ? 'Nothing matches these filters.' : filters.kind === 'suggestion' ? 'No suggestions yet.' : filters.kind === 'bug' ? 'No open bug reports.' : 'No posts yet.'),
    filtered
      ? h('button.btn', { type: 'button', onclick: () => { Object.assign(filters, { q: '', status: '', category: '', platform: '' }); render(); } }, 'Clear the filters')
      : h('a.btn.btn-primary', { href: filters.kind ? `/new?kind=${filters.kind}` : '/new' },
          filters.kind === 'suggestion' ? 'Suggest a feature' : filters.kind === 'bug' ? 'Report a bug' : 'New post'));
}

async function load(reset) {
  if (loading) return;
  loading = true;
  if (reset) {
    cursor = null; listEl.setAttribute('aria-busy', 'true'); moreEl.replaceChildren();
    // render() puts the list back into the page, which would restart the old rows' entrance;
    // they only fade out while the new ones load, and only the new rows come in.
    for (const r of listEl.children) { r.classList.remove('in'); r.style.animation = 'none'; }
  }
  const p = new URLSearchParams({ sort: filters.sort });
  for (const k of ['kind', 'q', 'status', 'category', 'platform']) if (filters[k]) p.set(k, filters[k]);
  if (filters.closed) p.set('closed', '1');
  if (cursor) p.set('cursor', cursor);
  try {
    const data = await api('GET', `/api/posts?${p}`);
    if (reset) listEl.replaceChildren();
    const rows = data.posts.map(row);
    // The first rows of each new list come in one after another.
    rows.slice(0, 10).forEach((r, i) => { r.classList.add('in'); r.style.setProperty('--i', i); });
    listEl.append(...rows);
    cursor = data.next;
    moreEl.replaceChildren();
    if (!listEl.children.length) moreEl.append(emptyState());
    else if (cursor) moreEl.append(h('button.btn', { type: 'button', onclick: () => load(false) }, 'Load more'));
  } catch (e) {
    toast(e.message, true);
  } finally {
    loading = false;
    listEl.removeAttribute('aria-busy');
  }
}

function select(name, label, options, value) {
  const el = h('select', { 'aria-label': label, name },
    h('option', { value: '' }, label), ...options.map(o => h('option', { value: o.id, selected: o.id === value }, o.label)));
  el.addEventListener('change', () => { filters[name] = el.value; syncUrl(); load(true); });
  return el;
}

function statusOptions() {
  if (filters.kind) return statusesFor(state.config, filters.kind);
  const seen = new Map();
  for (const k of ['bug', 'suggestion']) for (const s of statusesFor(state.config, k)) if (!seen.has(s.id)) seen.set(s.id, s);
  return [...seen.values()];
}

function render() {
  syncUrl();
  const { config } = state;
  const title = { bug: 'Bugs', suggestion: 'Suggestions' }[filters.kind] || 'Bugs and suggestions';
  document.title = `${title} · NepTune Feedback`;

  // One text for every tab, so switching tabs changes only the heading and nothing below moves.
  // The heading settles in on the first load only.
  const head = h(`section.page-head.home${drawn ? '.still' : ''}`, {}, h('h1', {}, title),
    h('p', {}, "Tell the NepTune team what's broken or what the app should do next. Contributors answer here and say which version brings the fix."));
  drawn = true;

  const seg = h('nav.seg', { 'aria-label': 'Kind' }, ...[['', 'All'], ['bug', 'Bugs'], ['suggestion', 'Suggestions']].map(([k, l]) =>
    h('button', { type: 'button', 'aria-pressed': String(filters.kind === k), onclick: () => { filters.kind = k; filters.status = ''; filters.category = ''; render(); } }, l)));

  const search = h('input', { type: 'search', name: 'q', placeholder: 'Search', value: filters.q, 'aria-label': 'Search posts' });
  let t;
  search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { filters.q = search.value.trim(); syncUrl(); load(true); }, 250); });

  const closed = h('input', { type: 'checkbox', checked: filters.closed });
  closed.addEventListener('change', () => { filters.closed = closed.checked; syncUrl(); load(true); });

  const filterBox = h('div.filters', {},
    h('div.search', {}, icon('search'), search),
    h('button.btn.btn-sm.filter-btn', { type: 'button', onclick: () => filterBox.classList.toggle('open') }, icon('filter'), 'Filters'),
    h('div.more', {},
      select('status', 'Any status', statusOptions(), filters.status),
      select('category', 'Any category', filters.kind ? categoriesFor(config, filters.kind) : config.categories, filters.category),
      select('platform', 'Any platform', config.platforms, filters.platform),
      (() => {
        const s = h('select', { 'aria-label': 'Sort', name: 'sort' }, ...[['top', 'Top'], ['new', 'New'], ['updated', 'Recently updated']].map(([v, l]) => h('option', { value: v, selected: v === filters.sort }, `Sort: ${l}`)));
        s.addEventListener('change', () => { filters.sort = s.value; syncUrl(); load(true); });
        return s;
      })(),
      h('label.toggle', {}, closed, 'Show closed')));

  app.replaceChildren(head, seg, filterBox, listEl, moreEl);
  placePill(seg);
  load(true);
}

boot().then(render).catch(e => { app.replaceChildren(h('p.empty', {}, e.message)); });
