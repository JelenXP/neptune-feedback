// Markdown shown while you type, as in Discord's message box: **bold** turns bold, *italic*
// slants, `code` gets its tint, and the marks stay visible but quiet. The textarea stays a plain
// textarea (its text is transparent) over a mirror that draws the same text styled.
// Only styles that keep every letter's width are used, so the caret always matches.

import { parseInline, HEADING, SUBTEXT, QUOTE, QUOTE_ALL, ITEM, FENCE } from './md.mjs';

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const mk = s => `<span class="mk">${esc(s)}</span>`;
const WRAP = { b: 'b', i: 'i', bi: 'b class="bi"', u: 'u', s: 's', sp: 'span class="sp"' };

// The same nodes the finished comment uses, with every mark kept in place.
function marked(nodes) {
  return nodes.map(n => {
    if (typeof n === 'string') return esc(n);
    if (n.t === 'esc') return mk('\\') + esc(n.v);
    if (n.t === 'code') return `${mk('`')}<code>${esc(n.v)}</code>${mk('`')}`;
    if (n.t === 'link') return `${mk('[')}<span class="ln">${esc(n.text)}</span>${mk('](')}<span class="url">${esc(n.url)}</span>${mk(')')}`;
    if (n.t === 'url') return `<span class="ln">${esc(n.v)}</span>`;
    const tag = WRAP[n.t];
    return `${mk(n.mark)}<${tag}>${marked(n.kids)}</${tag.split(' ')[0]}>${mk(n.mark)}`;
  }).join('');
}
const inline = text => marked(parseInline(text));

export function highlight(src) {
  const out = [];
  let fence = false;
  let quoteAll = false;
  for (const line of String(src).split('\n')) {
    if (FENCE.test(line)) { fence = !fence; out.push(mk(line)); continue; }
    if (fence) { out.push(`<span class="pre">${esc(line)}</span>`); continue; }
    let m;
    if (!quoteAll && (m = line.match(QUOTE_ALL))) { quoteAll = true; out.push(`${mk(m[0])}<span class="q">${inline(line.slice(m[0].length))}</span>`); continue; }
    if (quoteAll) { out.push(`<span class="q">${inline(line)}</span>`); continue; }
    if ((m = line.match(HEADING))) { out.push(`${mk(m[0])}<span class="h h${m[1].length}">${inline(line.slice(m[0].length))}</span>`); continue; }
    if ((m = line.match(SUBTEXT))) { out.push(`${mk(m[0])}<span class="sub">${inline(line.slice(m[0].length))}</span>`); continue; }
    if ((m = line.match(QUOTE))) { out.push(`${mk(m[0])}<span class="q">${inline(line.slice(m[0].length))}</span>`); continue; }
    if ((m = line.match(ITEM))) { out.push(`<span class="li">${esc(m[0])}</span>${inline(line.slice(m[0].length))}`); continue; }
    out.push(inline(line));
  }
  // A last empty line still needs its height, or the caret drops below the mirror.
  return out.join('\n') + '\u200b';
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
