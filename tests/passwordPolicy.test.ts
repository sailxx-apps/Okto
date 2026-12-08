import { expect, it } from 'vitest';
import { newPasswordIssue } from '../src/lib/passwordPolicy';

it('accepts long passphrases without imposing character classes', () => {
  expect(newPasswordIssue('two quiet hills')).toBeNull();
  expect(newPasswordIssue('fourteen chars')).toBe('length');
  expect(newPasswordIssue(' '.repeat(15))).toBe('length');
});

it('flags the wrong keyboard layout in new passwords', () => {
  expect(newPasswordIssue('long passphras\u0435')).toBe('keyboard');
});
