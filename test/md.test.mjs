import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown as md } from '../public/js/md.mjs';

test('no HTML from a comment survives', () => {
  const out = md('<img src=x onerror=alert(1)> <script>alert(1)</script>');
  assert.ok(!out.includes('<img') && !out.includes('<script'));
  assert.ok(out.includes('&lt;script&gt;'));
});

test('only http and https links become links', () => {
  assert.equal(md('[x](javascript:alert(1))'), '<p>[x](javascript:alert(1))</p>');
  assert.ok(md('[PR](https://github.com/a/b/pull/1)').includes('<a href="https://github.com/a/b/pull/1" rel="nofollow noopener ugc" target="_blank">PR</a>'));
  assert.ok(!md('[x](https://e.com/"onmouseover="alert(1))').includes('"onmouseover'));
});

test('formatting', () => {
  assert.equal(md('**bold** and `a<b`'), '<p><strong>bold</strong> and <code>a&lt;b</code></p>');
  assert.equal(md('- one\n- two'), '<ul><li>one</li><li>two</li></ul>');
  assert.equal(md('```\n<x>\n```'), '<pre><code>&lt;x&gt;</code></pre>');
  assert.equal(md('> quoted'), '<blockquote>quoted</blockquote>');
});

test('formatting works as on Discord', () => {
  assert.equal(md('*x* y **zz**'), '<p><em>x</em> y <strong>zz</strong></p>');
  assert.equal(md('***both***'), '<p><strong><em>both</em></strong></p>');
  assert.equal(md('_it_ __under__ ~~gone~~'), '<p><em>it</em> <u>under</u> <s>gone</s></p>');
  assert.equal(md('**a *b* c**'), '<p><strong>a <em>b</em> c</strong></p>');
  assert.equal(md('*a **b** c*'), '<p><em>a <strong>b</strong> c</em></p>');
  assert.equal(md('||secret||'), '<p><span class="spoiler" tabindex="0">secret</span></p>');
  assert.equal(md('snake_case_name and 2 * 3 * 4'), '<p>snake_case_name and 2 * 3 * 4</p>');
  assert.equal(md('\\*not italic\\*'), '<p>*not italic*</p>');
  assert.equal(md('`**raw**`'), '<p><code>**raw**</code></p>');
});

test('headings, small text and quotes as on Discord', () => {
  assert.equal(md('# Big\n## Medium\n### Small'), '<h3 class="md-h">Big</h3><h4 class="md-h">Medium</h4><h5 class="md-h">Small</h5>');
  assert.equal(md('#nospace'), '<p>#nospace</p>');
  assert.equal(md('-# fine print'), '<p class="md-sub">fine print</p>');
  assert.equal(md('>>> one\ntwo'), '<blockquote><p>one<br>two</p></blockquote>');
  assert.equal(md('line one\nline two'), '<p>line one<br>line two</p>');
});
