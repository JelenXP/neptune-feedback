// The form for a new post, drawn from the form definitions in the site's config.
// /new first asks whether it is a bug or a suggestion, then shows that form in steps.
// /new?kind=bug|suggestion skips the question, /new?edit=<id> edits your own post.

import { api, uploadFile } from './api.mjs';
import { boot, state, h, $, $$, icon, toast, signInDialog, statusBar } from './app.mjs';
import { validatePost, categoriesFor, platformQuestions, statusesFor, TITLE_MAX } from './shared/validate.mjs';
import { offerNotifications } from './push.mjs';
import { liveMarkdown } from './md-live.mjs';

const app = $('#app');
const params = new URLSearchParams(location.search);
const editId = params.get('edit');
const DRAFT = 'nf-draft';
const MAX_MB = { image: 10, video: 25, log: 2 };

let data = {
  kind: params.get('kind') === 'suggestion' ? 'suggestion' : 'bug',
  title: '', category: '', category_other: '', platforms: [], fields: {}, platform_details: {}, visibility: 'public',
};
const uploads = {};      // field id → [{ key, id, name, kind, state: 'busy' | 'done' | 'error', error }]
let errors = {};
let turnstileToken = null;
let sending = false;
// The form shows once the kind is known: from the link, an edit, a draft or the first question.
let chosen = !!editId || ['bug', 'suggestion'].includes(params.get('kind'));

const signedIn = () => !!state.me?.user;
const formDef = () => state.config.forms[data.kind] || [];

// ---------- Draft ----------
const saveDraft = () => { syncSteps(); if (!editId) try { localStorage.setItem(DRAFT, JSON.stringify(data)); } catch { /* private mode */ } };

// Marks the steps whose required answers are all filled in.
const STEP_KEYS = [k => ['title', 'category', 'category_other'].includes(k), k => k === 'platforms' || k.startsWith('platform.'), k => k.startsWith('fields.')];
function syncSteps() {
  const steps = app.querySelectorAll('.flow > .step');
  if (!steps.length) return;
  const keys = Object.keys(validatePost(state.config, data, { signedIn: signedIn() }).errors || {});
  STEP_KEYS.forEach((test, i) => steps[i]?.classList.toggle('done', !keys.some(test)));
}
function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) || 'null');
    if (d && typeof d === 'object') {
      const kind = params.get('kind');
      data = { ...data, ...d, kind: kind === 'bug' || kind === 'suggestion' ? kind : d.kind || data.kind };
      return !!(d.title || Object.keys(d.fields || {}).length);
    }
  } catch { /* nothing saved */ }
  return false;
}

// ---------- Small builders ----------
function field(id, label, control, { hint, optional, error, extra } = {}) {
  const err = error ? h('p.err', { id: `${id}-err` }, error) : null;
  if (err) (control.querySelector?.('textarea') || control).setAttribute?.('aria-describedby', `${id}-err`);
  return h(`div.field${error ? '.invalid' : ''}`, { dataset: { field: id } },
    h('label', { for: id }, label, optional ? h('span.opt', {}, ' (optional)') : null),
    hint ? h('p.hint', {}, hint) : null,
    control, extra || null, err);
}

function input(id, value, onInput, attrs = {}) {
  const el = h(attrs.rows ? 'textarea' : 'input', { id, name: id, ...(attrs.rows ? {} : { type: 'text' }), ...attrs });
  el.value = value || '';
  el.addEventListener('input', () => { onInput(el.value); saveDraft(); clearError(el); });
  return el;
}

// An error goes away as soon as its field is changed, not only on the next send.
function clearError(el) {
  const f = el.closest('.field.invalid, .platform-q label');
  if (!f) return;
  f.classList.remove('invalid');
  f.querySelector(':scope > .err')?.remove();
  el.removeAttribute('aria-describedby');
}

const sensitiveWarning = () => h('p.warn.sensitive-warn', {}, 'Public posts show this to everyone. Remove anything personal, or post as Unlisted.');

// ---------- Files ----------
function fileList(fieldId) {
  const box = h('div.files', { 'aria-live': 'polite' });
  const draw = () => box.replaceChildren(...(uploads[fieldId] || []).map(u =>
    h(`span.f${u.state === 'busy' ? '.busy' : u.state === 'error' ? '.bad' : ''}`, { title: u.error || u.name },
      icon(u.kind === 'log' ? 'file' : 'clip'),
      h('span', {}, u.state === 'busy' ? `Uploading ${u.name}` : u.state === 'error' ? `${u.name}: ${u.error}` : u.name),
      h('button', { type: 'button', 'aria-label': `Remove ${u.name}`, onclick: () => { uploads[fieldId] = uploads[fieldId].filter(x => x !== u); draw(); } }, icon('x')))));
  box.draw = draw;
  draw();
  return box;
}

function kindOfFile(file) {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  return 'log';
}

async function addFiles(fieldId, files, accept, max, list) {
  uploads[fieldId] ||= [];
  for (const file of files) {
    if (uploads[fieldId].length >= max) { toast(`Attach at most ${max} files here`, true); break; }
    const kind = kindOfFile(file);
    const u = { key: Math.random(), name: file.name, kind, state: 'busy' };
    if (!accept.includes(kind)) { u.state = 'error'; u.error = accept.includes('video') ? 'use an image or a video' : accept.includes('log') ? 'use a .txt or .log file' : 'use an image'; }
    // Images are shrunk before upload, so only videos and logs are checked here.
    else if (kind !== 'image' && file.size > MAX_MB[kind] * 1048576) { u.state = 'error'; u.error = `larger than ${MAX_MB[kind]} MB`; }
    uploads[fieldId].push(u);
    list.draw();
    if (u.state === 'error') continue;
    try { Object.assign(u, await uploadFile(file), { state: 'done' }); }
    catch (e) { u.state = 'error'; u.error = e.message; }
    list.draw();
  }
}

function dropZone(def) {
  const accept = def.type === 'log' ? ['log'] : def.accept || ['image'];
  const max = def.type === 'log' ? 1 : def.max || 5;
  const list = fileList(def.id);
  const picker = h('input', {
    type: 'file', class: 'sr', id: `${def.id}-file`, multiple: max > 1,
    accept: accept.map(a => ({ image: 'image/png,image/jpeg,image/webp,image/gif', video: 'video/mp4,video/webm,video/quicktime', log: '.txt,.log,text/plain' }[a])).join(','),
  });
  picker.addEventListener('change', () => { addFiles(def.id, [...picker.files], accept, max, list); picker.value = ''; });
  const what = accept.includes('video') ? 'images or videos' : accept.includes('log') ? 'a .txt or .log file' : 'images';
  const limits = accept.includes('video') ? 'Videos up to 25 MB' : accept.includes('log') ? 'Up to 2 MB' : 'Up to 10 MB each';
  const zone = h('div.drop', {},
    h('div.drop-row', {},
      h('label.btn.btn-sm', { for: picker.id }, icon('clip'), accept.includes('log') ? 'Attach a file' : 'Choose files'),
      h('span', {}, `or drop ${what} here. ${limits}`)),
    picker, list);
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('over'); addFiles(def.id, [...e.dataTransfer.files], accept, max, list); });
  return zone;
}

// ---------- Sections ----------
function choose(kind) {
  if (data.kind !== kind) { data.kind = kind; data.category = ''; errors = {}; }
  chosen = true;
  if (location.search) history.replaceState(null, '', '/new');
  saveDraft();
  const swap = () => { render(); scrollTo({ top: 0 }); };
  if (document.startViewTransition && matchMedia('(prefers-reduced-motion: no-preference)').matches) document.startViewTransition(swap);
  else swap();
}

function chooser() {
  document.title = 'New post · NepTune Feedback';
  // Each card ends in the post's own status bar, which runs to the end when you point at it:
  // what happens to a bug or an idea once it is sent.
  const card = (kind, title, text, ic, from, to) => {
    const first = statusesFor(state.config, kind).find(s => !s.closed);
    const bar = statusBar({ kind, status: first?.id }, { large: true });
    bar.removeAttribute('role'); bar.removeAttribute('aria-label');
    bar.querySelector('.seek-times').replaceChildren(h('span.now', {}, from), h('span', {}, to));
    return h('button.choice', { type: 'button', onclick: () => choose(kind) },
      h('span.choice-ic', {}, icon(ic)), h('strong', {}, title), h('span.choice-text', {}, text),
      h('span.choice-bar', { 'aria-hidden': 'true' }, bar));
  };
  app.replaceChildren(
    h('section.page-head', {}, h('h1', {}, 'New post'), h('p', {}, 'What are you posting? Each one has its own short form.')),
    h('div.choices', {},
      card('bug', 'Bug', "Something in NepTune doesn't work the way it should.", 'bug', 'Reported', 'Fixed in a version'),
      card('suggestion', 'Suggestion', 'An idea for a new feature, or for making one better.', 'idea', 'Suggested', 'Shipped')),
    h('p.choices-note', {}, 'Not sure which? Pick either. You can switch inside the form.'));
}

function titleField() {
  const similar = h('div.similar', { hidden: true, 'aria-live': 'polite' });
  let t;
  const el = input('title', data.title, v => {
    data.title = v;
    clearTimeout(t);
    t = setTimeout(async () => {
      if (editId || v.trim().length < 4) { similar.hidden = true; return; }
      try {
        const { posts } = await api('GET', `/api/similar?q=${encodeURIComponent(v)}`);
        similar.hidden = !posts.length;
        similar.replaceChildren(h('strong', {}, 'Is it one of these?'),
          h('ul', {}, ...posts.map(p => h('li', {}, h('a', { href: `/p/${p.id}`, target: '_blank' }, p.title)))),
          h('p.muted', { style: 'margin:8px 0 0' }, 'If it is, vote on it or add a comment there instead.'));
      } catch { similar.hidden = true; }
    }, 350);
  }, { maxlength: TITLE_MAX, autocomplete: 'off', placeholder: data.kind === 'bug' ? 'Lyrics drift after seeking on Android TV' : 'A sleep timer that fades the music out' });
  return field('title', 'Title', el, { error: errors.title, hint: data.kind === 'bug' ? 'What goes wrong, in one line' : 'The idea, in one line', extra: similar });
}

function categoryField() {
  const cats = categoriesFor(state.config, data.kind);
  const sel = h('select', { id: 'category', name: 'category' }, h('option', { value: '' }, 'Choose a category'),
    ...cats.map(c => h('option', { value: c.id, selected: c.id === data.category }, c.label)));
  const other = input('category_other', data.category_other, v => { data.category_other = v; }, { maxlength: 60, placeholder: 'What part of NepTune is it about' });
  const otherWrap = field('category_other', 'Which part', other, { error: errors.category_other });
  otherWrap.hidden = data.category !== 'other';
  sel.addEventListener('change', () => { data.category = sel.value; otherWrap.hidden = sel.value !== 'other'; saveDraft(); if (sel.value === 'other') other.focus(); });
  return [field('category', 'Category', sel, { error: errors.category }), otherWrap];
}

function platformsField() {
  const qs = h('div.platform-qs');
  const warn = sensitiveWarning();
  const cards = new Map();
  const card = ({ platform, questions }) => {
    if (cards.has(platform.id)) return cards.get(platform.id);
    const answers = (data.platform_details[platform.id] ||= {});
    const el = h('div.platform-q.enter', {},
        h('h3', {}, platform.label),
        h('div.cols', {}, ...questions.map(q => {
          const id = `pq-${platform.id}-${q.id}`;
          const err = errors[`platform.${platform.id}.${q.id}`];
          const el = input(id, answers[q.id], v => { answers[q.id] = v; }, { placeholder: q.placeholder || '', maxlength: 80 });
          return h('label', { for: id }, h('span', {}, q.label, h('span.opt', {}, ' (optional)')), el, err ? h('span.err', {}, err) : null);
        })));
    el.addEventListener('animationend', () => el.classList.remove('enter'), { once: true });
    cards.set(platform.id, el);
    return el;
  };
  // One warning under the cards, shown when any of them asks for something personal.
  const drawQuestions = () => {
    const list = platformQuestions(state.config, data.kind, data.platforms);
    const keep = new Set(list.map(x => x.platform.id));
    for (const [id, el] of cards) if (!keep.has(id)) { cards.delete(id); el.remove(); }
    const sensitive = list.some(x => x.questions.some(q => q.sensitive));
    qs.replaceChildren(...list.map(card), ...(sensitive ? [warn] : []));
  };
  const chips = h('div.chips', { role: 'group', 'aria-labelledby': 'platforms-label' }, ...state.config.platforms.map(p => {
    const cb = h('input', { type: 'checkbox', value: p.id, checked: data.platforms.includes(p.id) });
    cb.addEventListener('change', () => {
      data.platforms = cb.checked ? [...data.platforms, p.id] : data.platforms.filter(x => x !== p.id);
      saveDraft();
      delete errors.platforms;
      clearError(cb);
      const gone = !cb.checked && cards.get(p.id);
      if (gone && matchMedia('(prefers-reduced-motion: no-preference)').matches) {
        gone.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-8px) scale(0.98)' }], { duration: 180, easing: 'ease-in' }).finished.then(drawQuestions);
      } else drawQuestions();
    });
    return h('label.chip', {}, cb, p.label);
  }));
  drawQuestions();
  const f = h(`div.field${errors.platforms ? '.invalid' : ''}`, { dataset: { field: 'platforms' } },
    h('span.label#platforms-label', {}, 'Platforms'),
    h('p.hint', {}, data.kind === 'bug' ? 'Pick every platform where you saw it. Not in the app, like on Discord? Pick Other' : 'Pick every platform it is for'),
    chips, errors.platforms ? h('p.err', {}, errors.platforms) : null, qs);
  return f;
}

function formFields() {
  const fields = formDef().map(def => {
    const key = `fields.${def.id}`;
    const opts = { hint: def.hint, optional: !def.required, error: errors[key] };
    if (def.type === 'textarea') {
      // Long answers take the same Discord formatting as comments, shown while typing.
      const ta = input(def.id, data.fields[def.id], v => { data.fields[def.id] = v; }, { rows: def.rows || 4, maxlength: def.max, placeholder: def.placeholder || '' });
      const f = field(def.id, def.label, liveMarkdown(ta), opts);
      f.querySelector('label').after(h('a.md-hint', { href: 'https://support.discord.com/hc/en-us/articles/210298617', target: '_blank', rel: 'noopener', title: 'Formatting works as on Discord' }, 'Markdown works'));
      return f;
    }
    if (def.type === 'select') {
      const sel = h('select', { id: def.id, name: def.id }, h('option', { value: '' }, 'Choose one'),
        ...def.options.map(o => h('option', { value: o.id, selected: data.fields[def.id] === o.id }, o.label)));
      sel.addEventListener('change', () => { data.fields[def.id] = sel.value; saveDraft(); });
      return field(def.id, def.label, sel, opts);
    }
    if (def.type === 'files') {
      const f = h(`div.field${opts.error ? '.invalid' : ''}`, { dataset: { field: def.id } },
        h('span.label', {}, def.label, def.recommended ? h('span.opt', {}, ' (recommended)') : h('span.opt', {}, ' (optional)')),
        def.hint ? h('p.hint', {}, def.hint) : null,
        dropZone(def),
        opts.error ? h('p.err', {}, opts.error) : null);
      return f;
    }
    if (def.type === 'log') {
      const ta = input(def.id, data.fields[def.id], v => { data.fields[def.id] = v; }, { rows: 4, maxlength: def.max, class: 'mono', spellcheck: 'false', placeholder: 'Paste the log here' });
      return h(`div.field${opts.error ? '.invalid' : ''}`, { dataset: { field: def.id } },
        h('label', { for: def.id }, def.label, h('span.opt', {}, ' (optional)')),
        def.hint ? h('p.hint', {}, def.hint) : null,
        ta, dropZone(def),
        opts.error ? h('p.err', {}, opts.error) : null);
    }
    return null;
  });
  // As with the platforms: one warning for the whole step, under what it is about.
  if (formDef().some(d => d.sensitive && (d.type === 'files' || d.type === 'log'))) fields.push(sensitiveWarning());
  return fields;
}

function visibilityField() {
  if (editId) return null;
  const opt = (value, title, text) => {
    const r = h('input', { type: 'radio', name: 'visibility', value, checked: data.visibility === value });
    r.addEventListener('change', () => { data.visibility = value; saveDraft(); syncWarnings(); });
    return h('label.radio', {}, r, h('span.radio-dot', { 'aria-hidden': 'true' }), h('span.radio-text', {}, h('strong', {}, title), h('small', {}, text)));
  };
  // Signed out, the same two choices are shown: Unlisted is the one that applies, and Public
  // says what it takes, with the sign-in right there instead of inside a paragraph.
  const row = signedIn()
    ? [opt('public', 'Public', 'Listed on the site. Everyone can read, vote and comment'),
       opt('unlisted', 'Unlisted', 'Only developers, contributors and people with the link. They can make it public later')]
    : [h('div.radio.on', {}, h('span.radio-dot', { 'aria-hidden': 'true' }),
         h('span.radio-text', {}, h('strong', {}, 'Unlisted'), h('small', {}, 'Only developers, contributors and people with the link.'))),
       h('div.radio.locked', {}, h('span.radio-text', {}, h('strong', {}, icon('lock'), 'Public'), h('small', {}, 'Sign in to post publicly, comment and vote')),
         h('button.btn.btn-sm', { type: 'button', onclick: () => signInDialog() }, 'Sign in'))];
  return h('fieldset.field', { style: 'border:0;padding:0;margin:0' },
    h('legend.label', { style: 'padding:0;margin-bottom:12px' }, 'Who can see it'),
    h('div.radio-row', {}, ...row));
}

function syncWarnings() {
  const show = signedIn() && data.visibility === 'public' && !editId;
  for (const w of $$('.sensitive-warn', app)) w.hidden = !show && !(editId && data.visibility === 'public');
}

function turnstileBox() {
  const key = state.config.turnstile_site_key;
  if (signedIn() || !key || editId) return null;
  const box = h('div', { id: 'turnstile' });
  const draw = () => window.turnstile.render(box, { sitekey: key, theme: 'dark', callback: t => { turnstileToken = t; }, 'expired-callback': () => { turnstileToken = null; } });
  if (window.turnstile) queueMicrotask(draw);
  else document.head.append(h('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true, onload: draw }));
  return box;
}

// ---------- Send ----------
function payload() {
  const attachments = {};
  for (const [f, list] of Object.entries(uploads)) {
    const ids = list.filter(u => u.state === 'done').map(u => u.id);
    if (ids.length) attachments[f] = ids;
  }
  return { ...data, attachments, turnstile: turnstileToken };
}

function showErrors(next) {
  errors = next;
  render();
  const first = $('.field.invalid, .platform-q .err', app);
  first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  first?.querySelector('input, textarea, select')?.focus({ preventScroll: true });
}

async function send(e) {
  e.preventDefault();
  if (sending) return;
  if (Object.values(uploads).flat().some(u => u.state === 'busy')) return toast('Wait until the files finish uploading');
  const checked = validatePost(state.config, data, { signedIn: signedIn() });
  if (checked.errors) return showErrors(checked.errors);
  if (!signedIn() && state.config.turnstile_site_key && !turnstileToken) return toast('Confirm you are not a bot first', true);
  sending = true;
  const btn = $('button[type=submit]', app);
  btn.disabled = true;
  try {
    if (editId) {
      await api('PATCH', `/api/posts/${editId}`, payload());
      location.href = `/p/${editId}`;
      return;
    }
    const res = await api('POST', '/api/posts', payload());
    localStorage.removeItem(DRAFT);
    if (res.failed_attachments?.length) toast('Some files could not be attached. Add them again from the post', true);
    await offerNotifications(res.id);
    location.href = `/p/${res.id}?sent=1`;
  } catch (err) {
    if (err.data?.fields) showErrors(err.data.fields);
    else toast(err.message, true);
    if (window.turnstile && $('#turnstile')) { window.turnstile.reset('#turnstile'); turnstileToken = null; }
  } finally {
    sending = false;
    if (btn.isConnected) btn.disabled = false;
  }
}

// The form is a sequence, so it is drawn as the website's numbered steps.
const step = (title, ...body) => h('li.step', {}, h('h2', {}, title), h('div.step-body', {}, ...body.flat()));

function render() {
  if (!chosen) return chooser();
  const bug = data.kind === 'bug';
  const heading = editId ? 'Edit your post' : bug ? 'Report a bug' : 'Suggest a feature';
  document.title = `${heading} · NepTune Feedback`;
  const other = bug ? 'suggestion' : 'bug';
  const form = h('form.form', { novalidate: true, onsubmit: send },
    h('ol.flow', {},
      step(bug ? 'What goes wrong' : 'The idea', titleField(), categoryField()),
      step(bug ? 'Where it happens' : 'Where it belongs', platformsField()),
      step('Details', formFields()),
      step(editId ? 'Save' : 'Send', visibilityField(), turnstileBox(),
        h('div.submit-row', {},
          h('button.btn.btn-primary', { type: 'submit' }, editId ? 'Save changes' : bug ? 'Send bug report' : 'Send suggestion'),
          editId ? h('a.btn.btn-quiet', { href: `/p/${editId}` }, 'Cancel') : null))));
  queueMicrotask(syncSteps);
  app.replaceChildren(h('section.page-head', {}, h('h1', {}, heading),
    editId
      ? h('p', {}, 'You can edit your post for 24 hours after sending it. New files are added to the ones already there.')
      : h('p', {}, bug ? 'Not a bug but an idea? ' : 'Is something broken instead? ',
          h('button.link', { type: 'button', onclick: () => choose(other) }, bug ? 'Make it a suggestion' : 'Report a bug'))), form);
  syncWarnings();
}

async function start() {
  await boot();
  if (editId) {
    try {
      const { post, can } = await api('GET', `/api/posts/${encodeURIComponent(editId)}`);
      if (!can.edit) { app.replaceChildren(h('div.empty', {}, h('p', {}, 'This post can no longer be edited. Add a comment to it instead.'), h('a.btn', { href: `/p/${editId}` }, 'Back to the post'))); return; }
      const { platform_details: details = {}, ...fields } = post.fields;
      data = { kind: post.kind, title: post.title, category: post.category, category_other: post.category_other || '', platforms: post.platforms, fields, platform_details: details, visibility: post.visibility };
    } catch (e) { app.replaceChildren(h('p.empty', {}, e.message)); return; }
  } else if (loadDraft()) {
    chosen = true;
    toast('Your unsent draft is back');
  }
  render();
}

start().catch(e => app.replaceChildren(h('p.empty', {}, e.message)));
