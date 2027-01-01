// The VM view says against which recorded result a program was held, as core/src/trial/on_recorded.rs tells it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { comparedText } = await pageModule('compared-text.js');

test('what was compared is what the VM returned, or what it left when it returned nothing', () => {
  assert.match(comparedText('returned'), /against what the VM returned there\./);
  assert.match(comparedText('left'), /against what the VM left there for the script, because it returned nothing\./);
});

test('without a comparison neither of the two is claimed', () => {
  assert.match(comparedText(undefined), /against what the VM returned or left there\./);
});
