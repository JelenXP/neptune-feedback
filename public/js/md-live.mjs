// Markdown shown while you type, like a chat box: **bold** turns bold, `code` gets its tint,
// links their colour, and the marks stay visible but quiet. The textarea stays a plain
// textarea (its text is transparent) over a mirror that draws the same text styled.
// Only styles that keep every letter's width are used, so the caret always matches.

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const mk = s => `<span class="mk">${esc(s)}</span>`;

// The same inline rules as md.mjs, read left to right in one pass.
const INLINE = /`([^`\n]+)`|\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,500})\)|(https?:\/\/[^\s<)]{2,500})|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;

function inline(text) {
  let out = '';
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const before = text[m.index - 1];
    // A bare link needs a space or bracket before it, italics no star, as in md.mjs.
    if (m[4] && before !== undefined && !/[\s(]/.test(before)) continue;
    if (m[6] !== undefined && before === '*') continue;
    out += esc(text.slice(at, m.index));
    if (m[1] !== undefined) out += `${mk('`')}<code>${esc(m[1])}</code>${mk('`')}`;
    else if (m[2] !== undefined) out += `${mk('[')}<span class="ln">${esc(m[2])}</span>${mk('](')}<span class="url">${esc(m[3])}</span>${mk(')')}`;
    else if (m[4] !== undefined) out += `<span class="ln">${esc(m[4])}</span>`;
    else if (m[5] !== undefined) out += `${mk('**')}<b>${esc(m[5])}</b>${mk('**')}`;
    else out += `${mk('*')}<i>${esc(m[6])}</i>${mk('*')}`;
    at = m.index + m[0].length;
  }
  return out + esc(text.slice(at));
}

export function highlight(src) {
  const out = [];
  let fence = false;
  for (const line of String(src).split('\n')) {
    if (/^```/.test(line)) { fence = !fence; out.push(mk(line)); continue; }
    if (fence) { out.push(`<span class="pre">${esc(line)}</span>`); continue; }
    let m = line.match(/^(\s*>\s?)(.*)$/);
    if (m) { out.push(`${mk(m[1])}<span class="q">${inline(m[2])}</span>`); continue; }
    m = line.match(/^(\s*(?:[-*]|\d+[.)])\s+)(.*)$/);
    if (m) { out.push(`<span class="li">${esc(m[1])}</span>${inline(m[2])}`); continue; }
    out.push(inline(line));
  }
  // A last empty line still needs its height, or the caret drops below the mirror.
  return out.join('\n') + '​';
}

// The text-shaping properties a mirror needs to wrap lines exactly like the textarea.
const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'letterSpacing', 'wordSpacing', 'lineHeight',
  'textIndent', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing'];

export function liveMarkdown(ta) {
  const mirror = document.createElement('div');
  mirror.className = 'md-mirror';
  mirror.setAttribute('aria-hidden', 'true');
  const wrap = document.createElement('div');
  wrap.className = 'md-live';
  ta.replaceWith?.(wrap);
  wrap.append(mirror, ta);

  const fit = () => {
    const cs = getComputedStyle(ta);
    for (const p of COPY) mirror.style[p] = cs[p];
    // A scrollbar in the textarea takes width from the text; the mirror gives up the same.
    const bar = ta.offsetWidth - ta.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
    mirror.style.paddingRight = `${parseFloat(cs.paddingRight) + Math.max(0, bar)}px`;
  };
  const draw = () => {
    mirror.innerHTML = highlight(ta.value);
    mirror.scrollTop = ta.scrollTop;
  };
  ta.addEventListener('input', draw);
  ta.addEventListener('scroll', () => { mirror.scrollTop = ta.scrollTop; });
  new ResizeObserver(() => { fit(); draw(); }).observe(ta);
  // Text set from code (a draft, an edit, a reset after sending) shows too.
  const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(ta, 'value', { get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); draw(); } });
  fit();
  draw();
  return wrap;
}
