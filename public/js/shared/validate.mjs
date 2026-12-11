// Form rules shared by the page and the Worker, so both check a post the same way.

export const TITLE_MIN = 5;
export const TITLE_MAX = 120;
export const OTHER_MAX = 60;
export const COMMENT_MAX = 10000;
export const VERSION_RE = /^v?\d+(\.\d+){0,3}([-.+][0-9A-Za-z.-]{1,20})?$/;

export const categoriesFor = (config, kind) =>
  config.categories.filter(c => !c.kinds || c.kinds.includes(kind));

export const statusesFor = (config, kind) => config.statuses[kind] || [];

export const statusOf = (config, kind, id) =>
  statusesFor(config, kind).find(s => s.id === id) || { id, label: id };

export const openStatusIds = (config, kind) =>
  statusesFor(config, kind).filter(s => !s.closed).map(s => s.id);

// The follow-up questions for each platform picked. Only bugs ask them.
export function platformQuestions(config, kind, platforms) {
  if (kind !== 'bug') return [];
  return config.platforms
    .filter(p => platforms.includes(p.id))
    .map(p => ({ platform: p, questions: p.questions || [] }));
}

const str = v => (typeof v === 'string' ? v.trim() : '');

// Checks a post as the form sends it. Returns { value } when it is fine, else { errors }
// keyed by field ('title', 'category', 'platforms', 'fields.steps', 'platform.android.device'…).
export function validatePost(config, input, { signedIn = false } = {}) {
  const errors = {};
  const kind = input?.kind;
  if (kind !== 'bug' && kind !== 'suggestion') return { errors: { kind: 'Choose Bug or Suggestion' } };

  const title = str(input.title).replace(/\s+/g, ' ');
  if (title.length < TITLE_MIN) errors.title = `Write a title of at least ${TITLE_MIN} characters`;
  else if (title.length > TITLE_MAX) errors.title = `Keep the title under ${TITLE_MAX} characters`;

  const category = str(input.category);
  let categoryOther = null;
  if (!categoriesFor(config, kind).some(c => c.id === category)) errors.category = 'Choose a category';
  else if (category === 'other') {
    categoryOther = str(input.category_other);
    if (!categoryOther) errors.category_other = 'Say what it is about';
    else if (categoryOther.length > OTHER_MAX) errors.category_other = `Keep it under ${OTHER_MAX} characters`;
  }

  const known = new Set(config.platforms.map(p => p.id));
  const platforms = [...new Set(Array.isArray(input.platforms) ? input.platforms : [])].filter(p => known.has(p));
  if (!platforms.length) errors.platforms = 'Pick at least one platform';

  const fields = {};
  const attachments = {};
  const given = input.fields && typeof input.fields === 'object' ? input.fields : {};
  const files = input.attachments && typeof input.attachments === 'object' ? input.attachments : {};
  for (const f of config.forms[kind] || []) {
    const key = `fields.${f.id}`;
    if (f.type === 'files' || f.type === 'log') {
      const ids = Array.isArray(files[f.id]) ? files[f.id].filter(x => typeof x === 'string') : [];
      const max = f.type === 'log' ? 1 : f.max || 5;
      if (ids.length > max) errors[key] = `Attach at most ${max} files`;
      if (ids.length) attachments[f.id] = ids.slice(0, max);
    }
    if (f.type === 'files') continue;
    const v = str(given[f.id]);
    if (f.type === 'select') {
      if (v && !f.options.some(o => o.id === v)) errors[key] = 'Choose one of the options';
      else if (!v && f.required) errors[key] = 'Choose one of the options';
      if (v) fields[f.id] = v;
      continue;
    }
    if (!v) { if (f.required) errors[key] = 'Fill this in'; continue; }
    if (f.max && v.length > f.max) errors[key] = `Keep it under ${f.max.toLocaleString('en')} characters`;
    fields[f.id] = v;
  }

  const details = {};
  const givenDetails = input.platform_details && typeof input.platform_details === 'object' ? input.platform_details : {};
  for (const { platform, questions } of platformQuestions(config, kind, platforms)) {
    const answers = givenDetails[platform.id] || {};
    const out = {};
    for (const q of questions) {
      const v = str(answers[q.id]);
      if (!v) continue;
      if (v.length > 80) errors[`platform.${platform.id}.${q.id}`] = 'Keep it under 80 characters';
      else if (q.version && !VERSION_RE.test(v)) errors[`platform.${platform.id}.${q.id}`] = 'Write it like v1.2.0';
      else out[q.id] = v;
    }
    if (Object.keys(out).length) details[platform.id] = out;
  }
  if (Object.keys(details).length) fields.platform_details = details;

  const visibility = signedIn && input.visibility === 'unlisted' ? 'unlisted' : signedIn ? 'public' : 'unlisted';

  if (Object.keys(errors).length) return { errors };
  return { value: { kind, title, category, category_other: categoryOther, platforms, fields, attachments, visibility } };
}

// The text that search indexes: the answers to every free-text field.
export function searchBody(config, kind, fields) {
  return (config.forms[kind] || [])
    .filter(f => f.type === 'textarea')
    .map(f => fields[f.id] || '')
    .join('\n');
}
