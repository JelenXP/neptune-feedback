import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlight } from '../public/js/md-live.mjs';

// What the mirror shows must be the typed text letter for letter, or the caret drifts.
const text = html => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/​$/, '');

test('the mirror keeps every character the person typed', () => {
  for (const src of ['**text** and *it* `a<b` [x](https://e.com/a) https://e.com', '> quote **b**\n- one\n1. two\n```\n<x> **no**\n```\n', '<img src=x onerror=alert(1)>', '***', '', 'a\n\n']) {
    assert.equal(text(highlight(src)), src);
  }
});

test('marks stay visible and quiet, the text between them is styled', () => {
  assert.equal(highlight('**text**'), '<span class="mk">**</span><b>text</b><span class="mk">**</span>​');
  assert.ok(highlight('*it*').includes('<i>it</i>'));
  assert.ok(highlight('`x`').includes('<code>x</code>'));
});

test('nothing typed becomes HTML', () => {
  const out = highlight('<script>alert(1)</script> [a](https://e.com/"x=")');
  assert.ok(!out.includes('<script'));
  assert.ok(out.includes('&lt;script&gt;'));
});

test('inside a code block nothing is formatted', () => {
  assert.ok(!highlight('```\n**b**\n```').includes('<b>'));
});

test('the typing box keeps Discord marks too', () => {
  for (const src of ['# Title **b**', '-# small', '>>> all\nof it', '||sp|| __u__ ~~s~~ ***bi*** _i_', '\\*kept\\*']) {
    assert.equal(text(highlight(src)), src);
  }
  assert.ok(highlight('*x* y **zz**').includes('<i>x</i>'));
  assert.ok(highlight('# Title').includes('<span class="h h1">Title</span>'));
});
