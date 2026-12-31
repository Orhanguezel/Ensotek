import type { ReviewCreateInput, ReviewListParams } from './validation';

/** Visitors can only read reviews that are approved and active, whatever they ask for. */
export function publicReviewFilter<T extends Pick<ReviewListParams, 'approved' | 'active'>>(query: T): T {
  return { ...query, approved: true, active: true };
}

/** Moderation fields sent by a visitor are ignored; every submission waits for approval. */
export function publicReviewInput<T extends Pick<ReviewCreateInput, 'is_active' | 'is_approved' | 'display_order'>>(body: T): T {
  return { ...body, is_active: true, is_approved: false, display_order: 0 };
}

export function isPublicReview(review: { is_active: unknown; is_approved: unknown } | null | undefined): boolean {
  return Boolean(review?.is_active) && Boolean(review?.is_approved);
}

/** The reviewer's e-mail address never leaves the admin API. */
export function toPublicReview<T extends object>(review: T): Omit<T, 'email'> {
  const { email: _email, ...rest } = review as T & { email?: unknown };
  return rest as Omit<T, 'email'>;
}
