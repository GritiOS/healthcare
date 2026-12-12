import { describe, expect, it } from 'vitest';
import { followUpUntil, isOpenStatus, TRANSITIONS, visitCategory } from './rules';

describe('OPD rules', () => {
  it('allows cancellation only before the consultation', () => {
    expect(TRANSITIONS.cancel.from).toEqual(['arrived']);
    expect(TRANSITIONS.complete.from).toContain('on_hold');
  });
  it('knows open statuses', () => {
    expect(isOpenStatus('arrived')).toBe(true);
    expect(isOpenStatus('finished')).toBe(false);
  });
  it('computes the follow-up window across months', () => {
    expect(followUpUntil('2026-12-25', 7)).toBe('2027-01-01');
  });
  it('categorizes visits', () => {
    expect(visitCategory(true, 'new')).toBe('follow_up');
    expect(visitCategory(false, 'follow_up')).toBe('follow_up');
    expect(visitCategory(false, null)).toBe('new');
  });
});
