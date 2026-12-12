import { describe, expect, it } from 'vitest';
import { buildDay, isoWeekday, localDate, maskAddress, place, queueOrder, zonedInstant } from './rules';

const IST = 'Asia/Kolkata';

describe('time zones', () => {
  it('converts wall-clock times to instants and back', () => {
    expect(zonedInstant('2027-01-04', '09:30', IST).toISOString()).toBe('2027-01-04T04:00:00.000Z');
    expect(localDate(new Date('2027-01-04T20:00:00Z'), IST)).toBe('2027-01-05');
    expect(isoWeekday('2027-01-04')).toBe(1);
    expect(isoWeekday('2027-01-10')).toBe(7);
  });

  it('handles daylight-saving zones', () => {
    // New York: EST (-5) in January, EDT (-4) in July.
    expect(zonedInstant('2027-01-04', '09:00', 'America/New_York').toISOString()).toBe(
      '2027-01-04T14:00:00.000Z',
    );
    expect(zonedInstant('2027-07-05', '09:00', 'America/New_York').toISOString()).toBe(
      '2027-07-05T13:00:00.000Z',
    );
  });
});

describe('slots (AP-01, AP-02, AP-05)', () => {
  const day = (over: Partial<Parameters<typeof buildDay>[0]> = {}) =>
    buildDay({
      date: '2027-01-04',
      timeZone: IST,
      sessions: [{ startsAt: '09:00', endsAt: '10:00', slotMinutes: 15 }],
      leaves: [],
      booked: [],
      capacity: 1,
      overbookLimit: 1,
      now: new Date('2027-01-01T00:00:00Z'),
      ...over,
    });
  const at = (t: string) => zonedInstant('2027-01-04', t, IST);

  it('splits sessions into slots and counts bookings', () => {
    const d = day({ booked: [{ startsAt: at('09:15'), overbooked: false }] });
    expect(d.slots).toHaveLength(4);
    expect(d.slots.map((s) => s.available)).toEqual([true, false, true, true]);
  });

  it('marks past, leave and block slots', () => {
    const d = day({
      now: at('09:20'),
      leaves: [{ kind: 'block', startsAt: at('09:45'), endsAt: at('10:00') }],
    });
    expect(d.slots.map((s) => s.unavailableReason)).toEqual(['past', 'past', null, 'block']);
  });

  it('places within capacity, then only with an overbook up to the session limit', () => {
    let d = day({ booked: [{ startsAt: at('09:00'), overbooked: false }] });
    expect(place(d, at('09:00'), false)).toEqual({ ok: false, code: 'slot_full' });
    expect(place(d, at('09:00'), true)).toMatchObject({ ok: true, overbooked: true });
    d = day({
      booked: [
        { startsAt: at('09:00'), overbooked: false },
        { startsAt: at('09:30'), overbooked: true },
        { startsAt: at('09:30'), overbooked: false },
      ],
    });
    expect(place(d, at('09:00'), true)).toEqual({ ok: false, code: 'overbook_limit' });
    expect(place(d, at('09:07'), false)).toEqual({ ok: false, code: 'not_a_slot' });
  });
});

describe('queue order (R8-4)', () => {
  const e = (token: number, min: number, appt: number | null, priority = false) => ({
    tokenNumber: token,
    checkedInAt: new Date(Date.UTC(2027, 0, 4, 4, min)),
    appointmentStartsAt: appt === null ? null : new Date(Date.UTC(2027, 0, 4, 4, appt)),
    priority,
  });
  const entries = [e(1, 0, null), e(2, 1, 30), e(3, 2, 15), e(4, 3, null, true)];

  it('orders by arrival or appointments first, priority always first', () => {
    expect(queueOrder(entries, 'arrival').map((x) => x.tokenNumber)).toEqual([4, 1, 2, 3]);
    expect(queueOrder(entries, 'appointments_first').map((x) => x.tokenNumber)).toEqual([4, 3, 2, 1]);
  });
});

it('masks addresses', () => {
  expect(maskAddress('ravi@example.com')).toBe('r***@example.com');
  expect(maskAddress('+919876543210')).toBe('+91******3210');
});
