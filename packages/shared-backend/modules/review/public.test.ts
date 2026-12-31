import { describe, expect, test } from 'bun:test';
import { isPublicReview, publicReviewFilter, publicReviewInput, toPublicReview } from './public';

describe('public review rules', () => {
  test('visitors cannot list unapproved reviews', () => {
    expect(publicReviewFilter({ approved: false, active: false, limit: 5 })).toEqual({ approved: true, active: true, limit: 5 });
  });
  test('visitors cannot approve their own review', () => {
    expect(publicReviewInput({ name: 'A', is_approved: true, is_active: false, display_order: 9 }))
      .toEqual({ name: 'A', is_approved: false, is_active: true, display_order: 0 });
  });
  test('e-mail is removed from public output', () => {
    expect(toPublicReview({ id: '1', email: 'x@example.com', comment: 'c' })).toEqual({ id: '1', comment: 'c' });
  });
  test('only approved and active reviews are public', () => {
    expect(isPublicReview({ is_active: true, is_approved: true })).toBe(true);
    expect(isPublicReview({ is_active: true, is_approved: false })).toBe(false);
    expect(isPublicReview(null)).toBe(false);
  });
});
