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
