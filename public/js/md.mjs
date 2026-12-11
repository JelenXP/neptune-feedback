// Markdown as Discord writes it, for comments: # headings (#, ##, ###), -# small text,
// *italic* or _italic_, **bold**, ***bold italic***, __underline__, ~~strike~~, ||spoiler||,
// `code`, ``` code blocks ```, > quotes, >>> quotes to the end, - and 1. lists, [links](https://…),
// and \ to keep a mark as it is. Everything is escaped first, so no HTML from a comment survives.
//
// One parser serves both the finished comment (renderMarkdown) and the box you type in
// (md-live.mjs), so what you see while typing is what the comment shows.

export const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Inline marks, longest first so *** is not read as ** plus *.
const MARKS = ['***', '**', '__', '~~', '||', '*', '_'];
const KIND = { '***': 'bi', '**': 'b', '__': 'u', '~~': 's', '||': 'sp', '*': 'i', '_': 'i' };
const PUNCT = /[\\`*_{}[\]()#+\-.!|~>]/;
const LINK = /^\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,500})\)/;
const URL_RE = /^https?:\/\/[^\s<)]{2,500}/;
const word = c => c !== undefined && /[\p{L}\p{N}]/u.test(c);

function closing(s, mark, from) {
  for (let c = s.indexOf(mark, from); c !== -1; c = s.indexOf(mark, c + 1)) {
    if (c === from) continue;
    const inner = s.slice(from, c);
    if (!inner.trim()) continue;
    if (mark === '*' && (s[c + 1] === '*' || s[c - 1] === '*')) continue;
    if ((mark === '*' || mark === '_') && /^\s/.test(inner)) return -1;
    if (mark === '_' && word(s[c + 1])) continue;
    return c;
  }
  return -1;
}

// Text → a list of nodes: strings, and { t, ... } for code, links, escapes and marks.
export function parseInline(s) {
  const out = [];
  let text = '';
  const flush = () => { if (text) { out.push(text); text = ''; } };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\' && PUNCT.test(s[i + 1] || '')) { flush(); out.push({ t: 'esc', v: s[i + 1] }); i += 2; continue; }
    if (ch === '`') {
      const c = s.indexOf('`', i + 1);
      if (c > i + 1 && !s.slice(i + 1, c).includes('\n')) { flush(); out.push({ t: 'code', v: s.slice(i + 1, c) }); i = c + 1; continue; }
    }
    if (ch === '[') {
      const m = s.slice(i).match(LINK);
      if (m) { flush(); out.push({ t: 'link', text: m[1], url: m[2] }); i += m[0].length; continue; }
    }
    if (ch === 'h' && (i === 0 || /[\s(]/.test(s[i - 1]))) {
      const m = s.slice(i).match(URL_RE);
      if (m) { flush(); out.push({ t: 'url', v: m[0] }); i += m[0].length; continue; }
    }
    const mark = MARKS.find(m => s.startsWith(m, i));
    if (mark && !(mark === '_' && word(s[i - 1]))) {
      const c = closing(s, mark, i + mark.length);
      if (c !== -1) {
        flush();
        out.push({ t: KIND[mark], mark, kids: parseInline(s.slice(i + mark.length, c)) });
        i = c + mark.length;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

const TAGS = { b: ['<strong>', '</strong>'], i: ['<em>', '</em>'], bi: ['<strong><em>', '</em></strong>'], u: ['<u>', '</u>'], s: ['<s>', '</s>'], sp: ['<span class="spoiler" tabindex="0">', '</span>'] };
const a = (url, text) => `<a href="${esc(url)}" rel="nofollow noopener ugc" target="_blank">${text}</a>`;

function html(nodes) {
  return nodes.map(n => {
    if (typeof n === 'string') return esc(n).replace(/\n/g, '<br>');
    if (n.t === 'esc') return esc(n.v);
    if (n.t === 'code') return `<code>${esc(n.v)}</code>`;
    if (n.t === 'link') return a(n.url, esc(n.text));
    if (n.t === 'url') return a(n.v, esc(n.v));
    return TAGS[n.t][0] + html(n.kids) + TAGS[n.t][1];
  }).join('');
}
export const inline = text => html(parseInline(text));

// Line starts, shared with the typing box.
export const HEADING = /^(#{1,3}) (?=\S)/;
export const SUBTEXT = /^-# (?=\S)/;
export const QUOTE = /^> ?/;
export const QUOTE_ALL = /^>>> ?/;
export const ITEM = /^(\s*)([-*]|\d+[.)]) (?=\S)/;
export const FENCE = /^```/;

export function renderMarkdown(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const block = re => !(FENCE.test(lines[i]) || HEADING.test(lines[i]) || SUBTEXT.test(lines[i]) || QUOTE.test(lines[i]) || ITEM.test(lines[i]) || re?.test(lines[i]));
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (FENCE.test(line)) {
      const code = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
    } else if (QUOTE_ALL.test(line)) {
      // >>> quotes everything after it, as on Discord.
      const rest = [line.replace(QUOTE_ALL, ''), ...lines.slice(i + 1)];
      out.push(`<blockquote>${renderMarkdown(rest.join('\n'))}</blockquote>`);
      break;
    } else if (QUOTE.test(line)) {
      const q = [];
      while (i < lines.length && QUOTE.test(lines[i]) && !QUOTE_ALL.test(lines[i])) q.push(lines[i++].replace(QUOTE, ''));
      out.push(`<blockquote>${inline(q.join('\n'))}</blockquote>`);
    } else if ((m = line.match(HEADING))) {
      out.push(`<h${m[1].length + 2} class="md-h">${inline(line.slice(m[0].length))}</h${m[1].length + 2}>`);
      i++;
    } else if (SUBTEXT.test(line)) {
      out.push(`<p class="md-sub">${inline(line.replace(SUBTEXT, ''))}</p>`);
      i++;
    } else if (ITEM.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && ITEM.test(lines[i])) items.push(lines[i++].replace(ITEM, ''));
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(x => `<li>${inline(x)}</li>`).join('')}</${tag}>`);
    } else if (!line.trim()) {
      i++;
    } else {
      const p = [];
      while (i < lines.length && lines[i].trim() && block()) p.push(lines[i++]);
      out.push(`<p>${inline(p.join('\n'))}</p>`);
    }
  }
  return out.join('');
}
