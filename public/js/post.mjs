// One post: the status bar and its history, the answers, the comments, and the panel
// contributors use to move the work along.

import { api, uploadFile } from './api.mjs';
import {
  boot, state, h, $, icon, avatar, roleLabel, statusBar, voteWidget, timeEl, ago, fullDate,
  categoryLabel, platformLabel, kindLabel, toast, dialog, confirmDialog, signInDialog,
} from './app.mjs';
import { statusesFor, statusOf, categoriesFor } from './shared/validate.mjs';
import { renderMarkdown } from './md.mjs';
import { liveMarkdown } from './md-live.mjs';
import { offerNotifications, pushSupported } from './push.mjs';

const app = $('#app');
const id = location.pathname.split('/')[2];
const sent = new URLSearchParams(location.search).get('sent') === '1';
if (location.search) history.replaceState(null, '', location.pathname);
let post, can;

// After any action the post and its comments are both read again, so hiding, pinning or
// deleting a comment shows at once (reading only the post left the old comments on screen).
const reload = async () => {
  const [fresh] = await Promise.all([api('GET', `/api/posts/${id}`), loadComments()]);
  ({ post, can } = fresh);
  render();
};
const act = async (fn, ok) => {
  try { await fn(); if (ok) toast(ok); await reload(); }
  catch (e) { toast(e.message, true); }
};

// ---------- Head ----------
function head() {
  const tags = [];
  if (post.visibility === 'unlisted') tags.push(h('span.tag', { title: 'Only developers, contributors and people with the link see it' }, icon('lock'), 'Unlisted'));
  if (post.hidden) tags.push(h('span.tag', {}, 'Hidden by moderators'));
  const who = post.author
    ? h('span', {}, avatar(post.author), post.author.name, roleLabel(post.author.role) ? h('span.role', {}, roleLabel(post.author.role)) : null)
    : h('span', {}, 'Anonymous');
  return h('div.post-head', {},
    voteWidget(post, { canVote: can.vote }),
    h('div', {},
      h('h1', {}, post.title),
      h('div.meta', {},
        h('span', {}, icon(post.kind === 'bug' ? 'bug' : 'idea'), kindLabel(post.kind)),
        h('span', {}, categoryLabel(post)),
        h('span', {}, post.platforms.map(p => platformLabel(p)).join(', ')),
        who,
        h('span', {}, timeEl(post.created_at), post.edited_at ? h('span', { title: fullDate(post.edited_at) }, ' (edited)') : null),
        ...tags)));
}

function banners() {
  const out = [];
  const link = location.origin + location.pathname;
  if (post.anonymous && post.visibility === 'unlisted' && sent) {
    out.push(h('div.banner', {},
      h('strong', {}, 'Sent. '),
      'NepTune contributors see it now. Only people with this link can read it, so keep it to follow the replies: ',
      h('a', { href: link }, link), ' ',
      h('button.btn.btn-sm', { type: 'button', style: 'margin-left:6px', onclick: () => navigator.clipboard.writeText(link).then(() => toast('Link copied')) }, 'Copy link')));
  } else if (post.visibility === 'unlisted') {
    out.push(h('div.banner', {},
      h('strong', {}, 'Unlisted. '),
      'Only developers, contributors and people with the link can see this post.',
      can.visibility ? h('button.btn.btn-sm', { type: 'button', style: 'margin-left:10px', onclick: () => act(() => api('POST', `/api/posts/${id}/visibility`, { visibility: 'public' }), 'The post is public') }, 'Make it public') : null));
  }
  if (post.duplicate_of) {
    out.push(h('div.banner', {}, h('strong', {}, 'Duplicate. '), 'Follow the original: ', h('a', { href: `/p/${post.duplicate_of.id}` }, post.duplicate_of.title)));
  }
  return out;
}

// ---------- Status ----------
function statusPanel() {
  const history = post.history.length ? h('ol.history', {}, ...post.history.map(c => {
    const to = statusOf(state.config, post.kind, c.to_status);
    return h(`li${to.done ? '.done' : ''}`, {}, h('div', {},
      h('div', {}, h('strong', {}, to.label), c.version ? [' ', h('span.ver', {}, c.version)] : null,
        h('span.muted', {}, ` · ${c.name || 'Someone'} · `), timeEl(c.at)),
      c.note ? h('div.note', {}, c.note) : null));
  })) : null;
  const prs = post.prs.length ? h('ul.prs', {}, ...post.prs.map(pr => h('li', {},
    h('a', { href: pr.url, target: '_blank', rel: 'noopener' }, icon('pr'),
      h('span.t', {}, pr.title || `${pr.repo}#${pr.number}`), h('span.muted', {}, `#${pr.number}`),
      pr.state ? h(`span.state.${pr.state}`, {}, pr.state[0].toUpperCase() + pr.state.slice(1)) : null),
    can.moderate ? h('button.btn.btn-quiet.btn-sm', { type: 'button', 'aria-label': 'Remove this pull request', onclick: () => act(() => api('DELETE', `/api/posts/${id}/prs?url=${encodeURIComponent(pr.url)}`)) }, icon('x')) : null))) : null;
  const st = statusOf(state.config, post.kind, post.status);
  return h(`section.panel-seek${st.done ? '.done' : st.closed ? '.closed' : ''}`, { 'aria-label': 'Status' }, statusBar(post, { large: true }), history, prs);
}

// ---------- Answers ----------
const fileUrl = a => `/files/${a.id}`;

function media(list) {
  if (!list.length) return null;
  return h('div.media', {}, ...list.map(a => a.type.startsWith('video/')
    ? h('video', { src: fileUrl(a), controls: true, preload: 'metadata' })
    : a.type.startsWith('image/')
      ? h('a', { href: fileUrl(a), target: '_blank' }, h('img', { src: fileUrl(a), alt: a.name, loading: 'lazy' }))
      : h('a.file', { href: fileUrl(a) }, icon('file'), a.name)));
}

function answers() {
  const out = [];
  const files = post.attachments;
  for (const def of state.config.forms[post.kind] || []) {
    const value = post.fields[def.id];
    const attached = files.filter(a => a.field === def.id);
    if (!value && !attached.length) continue;
    let body;
    if (def.type === 'select') body = h('div.text', {}, def.options.find(o => o.id === value)?.label || value);
    else if (def.type === 'files') body = media(attached);
    else if (def.type === 'log') body = h('div', { style: 'display:grid;gap:10px' }, value ? h('pre.log', {}, value) : null, media(attached));
    else if (def.type === 'textarea') body = h('div.md.text-md', { html: renderMarkdown(value) });
    else body = h('div.text', {}, value);
    out.push(h('section.answer', {}, h('h2', {}, def.label), body));
  }
  // Files from a field that no longer exists in the form still show.
  const known = new Set((state.config.forms[post.kind] || []).map(f => f.id));
  const loose = files.filter(a => !known.has(a.field));
  if (loose.length) out.push(h('section.answer', {}, h('h2', {}, 'Files'), media(loose)));

  const details = post.fields.platform_details || {};
  const blocks = Object.entries(details).map(([pid, answers]) => {
    const p = state.config.platforms.find(x => x.id === pid);
    const qs = p?.questions || [];
    return h('div', {}, h('h3', {}, platformLabel(pid)), h('dl', {}, ...Object.entries(answers).flatMap(([q, v]) => [
      h('dt', {}, qs.find(x => x.id === q)?.label || q),
      h('dd', {}, qs.find(x => x.id === q)?.version ? h('span.ver', {}, v) : v),
    ])));
  });
  if (blocks.length) out.push(h('section.answer', {}, h('h2', {}, 'Devices'), h('div.details', {}, ...blocks)));
  if (post.duplicates.length) {
    out.push(h('section.answer', {}, h('h2', {}, 'Also reported as'),
      h('ul', { style: 'margin:0;padding-left:1.2em' }, ...post.duplicates.map(d => h('li', {}, h('a', { href: `/p/${d.id}` }, d.title))))));
  }
  return h('div.post-body', {}, ...out);
}

// ---------- Comments ----------
function reportDialog(type, targetId) {
  const ta = h('textarea', { rows: 3, maxlength: 500, placeholder: 'Spam, abuse, personal data…', 'aria-label': 'What is wrong' });
  const send = h('button.btn.btn-primary', { type: 'button' }, 'Send report');
  const d = dialog(h('h2', {}, 'Report to the moderators'), h('p.muted', {}, 'Contributors see the report in their inbox.'), ta,
    h('div.actions', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, 'Cancel'), send));
  send.addEventListener('click', async () => {
    try { await api('POST', '/api/reports', { target_type: type, target_id: targetId, reason: ta.value }); toast('Report sent'); d.close(); }
    catch (e) { toast(e.message, true); }
  });
}

// A spoiler opens when it is clicked or reached with the keyboard, as on Discord.
const reveal = e => { const s = e.target.closest?.('.spoiler'); if (s && (e.type === 'click' || e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); s.classList.add('shown'); } };
document.addEventListener('click', reveal);
document.addEventListener('keydown', reveal);

function comment(c) {
  const body = h('div.md', { html: renderMarkdown(c.body) });
  const actions = h('div.comment-actions');
  const signed = !!state.me?.user;
  if (c.can.edit) actions.append(h('button', { type: 'button', onclick: () => editComment(c, body, actions) }, 'Edit'));
  if (c.can.moderate) {
    actions.append(h('button', { type: 'button', onclick: () => act(() => api('POST', `/api/comments/${c.id}/moderate`, { pinned: !c.pinned })) }, c.pinned ? 'Unpin' : 'Pin'));
    actions.append(h('button', { type: 'button', onclick: () => act(() => api('POST', `/api/comments/${c.id}/moderate`, { hidden: !c.hidden }), c.hidden ? 'Comment shown again' : 'Comment hidden') }, c.hidden ? 'Show' : 'Hide'));
  }
  if (c.can.delete) actions.append(h('button', { type: 'button', onclick: async () => { if (await confirmDialog('Delete this comment?', 'It is removed for good, with its images.')) act(() => api('DELETE', `/api/comments/${c.id}`), 'Comment deleted'); } }, 'Delete'));
  if (signed && c.author?.id !== state.me.user.id) actions.append(h('button', { type: 'button', onclick: () => reportDialog('comment', c.id) }, 'Report'));
  // A hidden comment is gone for everyone else. The team and its author still get it, folded
  // into one line that says so, and can open it to read or show it again.
  if (c.hidden && !c.open) {
    const mine = c.author?.id && c.author.id === state.me?.user?.id;
    return h('article.comment.hidden-c', { id: `c-${c.id}` },
      h('span.hidden-ic', {}, icon('eyeoff')),
      h('div.hidden-line', {},
        h('span', {}, mine ? 'Your comment is hidden by the moderators. Only you and the team see it.' : `Hidden comment by ${c.author?.name || 'a deleted account'}. Others don't see it.`),
        h('button', { type: 'button', onclick: e => { c.open = true; e.target.closest('.comment').replaceWith(comment(c)); } }, 'Read it')));
  }
  return h(`article.comment${c.pinned ? '.pinned' : ''}${c.hidden ? '.hidden-c.open' : ''}`, { id: `c-${c.id}` },
    avatar(c.author, 'lg'),
    h('div', { style: 'min-width:0' },
      h('div.comment-head', {},
        h('strong', {}, c.author?.name || 'Deleted account'),
        roleLabel(c.author?.role) ? h('span.role', {}, roleLabel(c.author.role)) : null,
        c.is_post_author ? h('span.tag', {}, 'Author') : null,
        c.pinned ? h('span.muted', {}, icon('pin'), ' Pinned') : null,
        c.hidden ? h('span.tag', {}, icon('eyeoff'), 'Hidden') : null,
        h('a.muted', { href: `#c-${c.id}`, style: 'text-decoration:none' }, timeEl(c.created_at)),
        c.edited_at ? h('span.muted', {}, '(edited)') : null),
      body,
      media(c.attachments),
      actions));
}

function editComment(c, body, actions) {
  const ta = h('textarea', { rows: 4, maxlength: 10000, 'aria-label': 'Edit your comment' });
  ta.value = c.body;
  const save = h('button.btn.btn-primary.btn-sm', { type: 'button' }, 'Save');
  const box = h('div', { style: 'display:grid;gap:8px;margin-top:8px' }, liveMarkdown(ta), h('div', { style: 'display:flex;gap:8px' }, save, h('button.btn.btn-sm', { type: 'button', onclick: () => loadComments() }, 'Cancel')));
  body.replaceWith(box);
  actions.hidden = true;
  ta.focus();
  save.addEventListener('click', () => act(() => api('PATCH', `/api/comments/${c.id}`, { body: ta.value })).then(loadComments));
}

function composer() {
  if (!state.me?.user) {
    return h('div.signin-note', {}, post.anonymous && post.visibility === 'unlisted'
      ? 'Contributors may ask you something here. Sign in to answer, or keep this link to read their replies.'
      : 'Sign in to comment, add details or say why it happens. ',
    h('button.btn.btn-sm', { type: 'button', onclick: () => signInDialog('Sign in to comment') }, 'Sign in'));
  }
  if (!can.comment) return h('div.signin-note', {}, state.me.user.blocked ? 'Your account is blocked from commenting.' : 'Comments are closed here.');
  const ta = h('textarea', { rows: 3, maxlength: 10000, placeholder: post.kind === 'bug' ? 'Add details, or say why you think it happens' : 'What do you think of the idea', 'aria-label': 'Your comment' });
  const files = [];
  const list = h('div.files');
  const drawFiles = () => list.replaceChildren(...files.map(f => h('span.f', {}, icon('clip'), h('span', {}, f.state === 'busy' ? `Uploading ${f.name}` : f.name),
    h('button', { type: 'button', 'aria-label': `Remove ${f.name}`, onclick: () => { files.splice(files.indexOf(f), 1); drawFiles(); } }, icon('x')))));
  const picker = h('input.sr', { type: 'file', id: 'comment-file', accept: 'image/png,image/jpeg,image/webp,image/gif', multiple: true });
  picker.addEventListener('change', async () => {
    for (const file of [...picker.files].slice(0, 3 - files.length)) {
      const f = { name: file.name, state: 'busy' };
      files.push(f); drawFiles();
      try { Object.assign(f, await uploadFile(file), { state: 'done' }); } catch (e) { files.splice(files.indexOf(f), 1); toast(`${file.name}: ${e.message}`, true); }
      drawFiles();
    }
    picker.value = '';
  });
  // One box, like a message field: the text on top, a quiet toolbar along the bottom with
  // images on the left and the send button on the right. Send waits for some text.
  const send = h('button.btn.btn-primary.btn-sm', { type: 'submit', disabled: true }, 'Comment');
  const sync = () => { send.disabled = !ta.value.trim(); };
  ta.addEventListener('input', sync);
  const form = h('form.composer', {},
    h('label.sr', { for: 'comment-body' }, 'Your comment'), liveMarkdown(ta), list,
    h('div.composer-bar', {},
      picker, h('label.icon-btn', { for: 'comment-file', title: 'Add images (up to 3)' }, icon('clip'), h('span.sr', {}, 'Add images')),
      // Comments use Discord's formatting, so Discord's own guide explains it.
      h('a.composer-hint', { href: 'https://support.discord.com/hc/en-us/articles/210298617', target: '_blank', rel: 'noopener', title: 'Formatting works as on Discord' }, 'Markdown works'),
      send));
  ta.id = 'comment-body';
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (files.some(f => f.state === 'busy')) return toast('Wait until the images finish uploading');
    send.disabled = true;
    try {
      await api('POST', `/api/posts/${id}/comments`, { body: ta.value, attachments: files.map(f => f.id) });
      ta.value = '';
      sync();
      files.length = 0;
      drawFiles();
      await loadComments();
    } catch (err) { toast(err.message, true); }
    finally { send.disabled = false; }
  });
  return form;
}

const thread = h('section.thread', { 'aria-label': 'Comments' });
async function loadComments() {
  try {
    const { comments } = await api('GET', `/api/posts/${id}/comments`);
    const shown = comments.filter(c => !c.hidden).length;
    thread.replaceChildren(h('h2', {}, shown ? `${shown} ${shown === 1 ? 'comment' : 'comments'}` : 'Comments'),
      ...comments.map(comment), composer());
  } catch (e) { thread.replaceChildren(h('p', {}, e.message)); }
}

// ---------- Side panel ----------
function contributorBox() {
  if (!can.moderate) return null;
  const statuses = statusesFor(state.config, post.kind);
  const sel = h('select', { id: 'st' }, ...statuses.map(s => h('option', { value: s.id, selected: s.id === post.status }, s.label)));
  const version = h('input', { type: 'text', placeholder: 'v1.2.1', maxlength: 30, id: 'st-ver', value: post.fixed_in || '' });
  const dup = h('input', { type: 'text', placeholder: 'Link to the original post', id: 'st-dup' });
  const note = h('textarea', { rows: 3, maxlength: 2000, placeholder: 'What changed, or what is still missing', id: 'st-note' });
  const verWrap = h('label', { for: 'st-ver' }, 'Fixed in version', version);
  const dupWrap = h('label', { for: 'st-dup' }, 'Duplicate of', dup);
  const sync = () => { const s = statuses.find(x => x.id === sel.value); verWrap.hidden = !s?.version; dupWrap.hidden = !s?.duplicate; };
  sel.addEventListener('change', sync);
  sync();
  // The button wakes up once there is something to save: another status, or a note.
  const save = h('button.btn.btn-primary.btn-sm', { type: 'button', disabled: true }, 'Change status');
  const dirty = () => { save.disabled = sel.value === post.status && !note.value.trim() && version.value === (post.fixed_in || ''); };
  for (const el of [sel, note, version]) el.addEventListener('input', dirty);
  sel.addEventListener('change', dirty);
  save.addEventListener('click', () => act(() => api('POST', `/api/posts/${id}/status`, { status: sel.value, note: note.value, version: version.value, duplicate_of: dup.value }), 'Status changed'));

  const cats = categoriesFor(state.config, post.kind);
  const cat = h('select', { id: 'cat' }, ...cats.map(c => h('option', { value: c.id, selected: c.id === post.category }, c.label)));
  cat.addEventListener('change', () => act(() => api('POST', `/api/posts/${id}/meta`, { category: cat.value }), 'Category changed'));

  const pr = h('input', { type: 'url', placeholder: 'Link to a pull request', id: 'pr' });
  const addPr = h('button.icon-btn.add-btn', { type: 'button', 'aria-label': 'Attach pull request', title: 'Attach pull request', disabled: true }, icon('plus'));
  pr.addEventListener('input', () => { addPr.disabled = !pr.value.trim(); });
  pr.addEventListener('keydown', e => { if (e.key === 'Enter' && pr.value.trim()) { e.preventDefault(); addPr.click(); } });
  addPr.addEventListener('click', () => act(() => api('POST', `/api/posts/${id}/prs`, { url: pr.value }), 'Pull request attached'));

  const setVisibility = v => () => { if (post.visibility !== v) act(() => api('POST', `/api/posts/${id}/visibility`, { visibility: v }), v === 'public' ? 'Now public' : 'Now unlisted'); };
  const visibility = h('div.seg.seg-sm', { role: 'group', 'aria-label': 'Who can see it' },
    h('button', { type: 'button', 'aria-pressed': String(post.visibility === 'public'), onclick: setVisibility('public') }, 'Public'),
    h('button', { type: 'button', 'aria-pressed': String(post.visibility !== 'public'), onclick: setVisibility('unlisted') }, 'Unlisted'));
  const hide = h('button.btn-text', { type: 'button', onclick: () => act(() => api('POST', `/api/posts/${id}/hide`, { hidden: !post.hidden }), post.hidden ? 'Shown again' : 'Hidden') },
    icon(post.hidden ? 'eye' : 'eyeoff'), post.hidden ? 'Show the post again' : 'Hide the post');

  // Three groups: the status (with its own save), the post's details (saved as they change),
  // and who sees it.
  return h('section.box.tools', { 'aria-label': 'Contributor tools' },
    h('h2', {}, 'Contributor tools'),
    h('div.tool-group', {},
      h('label', { for: 'st' }, 'Status', sel), verWrap, dupWrap,
      h('label', { for: 'st-note' }, h('span', {}, 'Note', h('span.muted', {}, ' (optional)')), note),
      h('div.tool-save', {}, save)),
    h('div.tool-group', {},
      h('label', { for: 'cat' }, 'Category', cat),
      h('label', { for: 'pr' }, 'Pull request', h('div.input-add', {}, pr, addPr))),
    h('div.tool-group', {},
      h('span.tool-label', {}, 'Who can see it'), visibility, hide,
      post.edit_count ? h('button.btn-text', { type: 'button', onclick: showEdits }, `See ${post.edit_count} earlier ${post.edit_count === 1 ? 'version' : 'versions'}`) : null));
}

async function showEdits() {
  const { edits } = await api('GET', `/api/posts/${id}/edits`);
  const d = dialog(h('h2', {}, 'Earlier versions'),
    ...edits.map(e => h('div', { style: 'margin:12px 0;padding-top:12px;border-top:1px solid var(--line)' },
      h('p.muted.small', {}, `Before ${e.name || 'someone'} edited it ${ago(e.at)}`),
      h('pre.log', {}, JSON.stringify(e.before, null, 2)))),
    h('div.actions', {}, h('button.btn', { type: 'button', onclick: () => d.close() }, 'Close')));
}

function sideBox() {
  const signed = !!state.me?.user;
  const link = location.origin + location.pathname;
  const box = h('section.box', { 'aria-label': 'This post' });
  if (signed) {
    box.append(h('button.btn', { type: 'button', onclick: () => act(() => api('POST', `/api/posts/${id}/follow`, { follow: !post.following }), post.following ? 'You stopped following it' : 'You follow it now') },
      icon('bell'), post.following ? 'Following' : 'Follow'));
    if (post.following && pushSupported() && Notification.permission !== 'granted') {
      box.append(h('button.btn.btn-sm.btn-quiet', { type: 'button', onclick: () => offerNotifications(id) }, 'Get browser notifications'));
    }
  } else if (post.anonymous && pushSupported() && Notification.permission !== 'granted') {
    box.append(h('button.btn', { type: 'button', onclick: () => offerNotifications(id) }, icon('bell'), 'Notify me of replies'));
  }
  box.append(h('button.btn', { type: 'button', onclick: () => navigator.clipboard.writeText(link).then(() => toast('Link copied')) }, 'Copy link'));
  if (can.edit) box.append(h('a.btn', { href: `/new?edit=${id}` }, 'Edit'));
  if (can.visibility && !can.moderate && post.visibility === 'public') {
    box.append(h('button.btn.btn-sm.btn-quiet', { type: 'button', onclick: () => act(() => api('POST', `/api/posts/${id}/visibility`, { visibility: 'unlisted' }), 'Now unlisted') }, 'Make it unlisted'));
  }
  if (signed && post.author?.id !== state.me.user.id) box.append(h('button.btn.btn-sm.btn-quiet', { type: 'button', onclick: () => reportDialog('post', id) }, 'Report'));
  if (can.delete) {
    box.append(h('button.btn.btn-sm.btn-quiet.btn-danger', { type: 'button', onclick: async () => {
      if (!await confirmDialog('Delete this post for good?', 'The post, its comments and files are removed and cannot be brought back.')) return;
      try { await api('DELETE', `/api/posts/${id}`); location.href = '/'; } catch (e) { toast(e.message, true); }
    } }, 'Delete'));
  }
  return box;
}

function render() {
  document.title = `${post.title} · NepTune Feedback`;
  app.replaceChildren(h('div.post-grid', {},
    h('article', {}, head(), ...banners(), statusPanel(), answers()),
    h('aside.side', {}, contributorBox(), sideBox()),
    thread));
}

async function start() {
  await boot();
  try { ({ post, can } = await api('GET', `/api/posts/${id}`)); }
  catch (e) {
    app.replaceChildren(h('div.empty', {}, h('h1', { style: 'margin-bottom:12px' }, 'This post is not here'),
      h('p', {}, e.status === 404 ? 'It was deleted, hidden by the moderators, or the link is wrong.' : e.message),
      h('a.btn', { href: '/' }, 'See all posts')));
    return;
  }
  render();
  await loadComments();
  if (location.hash.startsWith('#c-')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

start().catch(e => app.replaceChildren(h('p.empty', {}, e.message)));
