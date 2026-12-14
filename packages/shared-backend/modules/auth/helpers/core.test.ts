import { expect, mock, test } from 'bun:test';
import bcrypt from 'bcryptjs';

mock.module('../../../core/env', () => ({ env: {} }));
mock.module('../repository', () => ({ repoCreateRefreshToken: mock() }));
const { verifyPasswordSmart } = await import('./core');

test('uninitialized seed hashes cannot authenticate', async () => {
  expect(await verifyPasswordSmart('temporary.hash.needs.reset', 'example')).toBe(false);
});

test('initialized accounts still use their stored hash', async () => {
  const hash = await bcrypt.hash('test-only-password', 4);
  expect(await verifyPasswordSmart(hash, 'test-only-password')).toBe(true);
  expect(await verifyPasswordSmart(hash, 'wrong')).toBe(false);
});
