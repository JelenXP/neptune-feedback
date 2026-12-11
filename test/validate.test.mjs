import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as config } from '../public/js/shared/defaults.mjs';
import { validatePost, platformQuestions, categoriesFor } from '../public/js/shared/validate.mjs';
import { bugInput } from './helpers.mjs';

test('a complete bug passes', () => {
  const { value, errors } = validatePost(config, bugInput(), { signedIn: true });
  assert.equal(errors, undefined);
  assert.equal(value.visibility, 'public');
  assert.deepEqual(value.fields.platform_details, { android: { device: 'Pixel 8', os_version: '15', app_version: 'v1.2.0' } });
});

test('a visitor always posts unlisted', () => {
  assert.equal(validatePost(config, bugInput({ visibility: 'public' })).value.visibility, 'unlisted');
});

test('a signed-in author can choose unlisted', () => {
  assert.equal(validatePost(config, bugInput({ visibility: 'unlisted' }), { signedIn: true }).value.visibility, 'unlisted');
});

test('missing fields are named', () => {
  const { errors } = validatePost(config, bugInput({ title: 'x', platforms: [], fields: {} }));
  assert.ok(errors.title && errors.platforms && errors['fields.steps']);
});

test('Other needs its own text', () => {
  assert.ok(validatePost(config, bugInput({ category: 'other' })).errors.category_other);
  assert.equal(validatePost(config, bugInput({ category: 'other', category_other: 'Equalizer' })).value.category_other, 'Equalizer');
});

test('each platform asks its own questions, and only for bugs', () => {
  const q = platformQuestions(config, 'bug', ['web', 'android']);
  assert.deepEqual(q.map(x => x.platform.id), ['android', 'web']);
  assert.deepEqual(q[1].questions.map(x => x.id), ['browser']);
  assert.deepEqual(platformQuestions(config, 'suggestion', ['android']), []);
});

test('the app version must look like a version', () => {
  const { errors } = validatePost(config, bugInput({ platform_details: { android: { app_version: 'latest' } } }));
  assert.ok(errors['platform.android.app_version']);
});

test('New feature is a category for suggestions only', () => {
  assert.ok(categoriesFor(config, 'suggestion').some(c => c.id === 'new_feature'));
  assert.ok(!categoriesFor(config, 'bug').some(c => c.id === 'new_feature'));
});
