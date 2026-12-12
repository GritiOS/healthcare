import type { EncounterStatus } from '@hms/contracts';

export type VisitAction =
  'start' | 'hold' | 'resume' | 'complete' | 'close_direct' | 'cancel' | 'entered_in_error';

/** Encounter transitions (PATIENT_WORKFLOW.md §2.2, OP-04). */
export const TRANSITIONS: Record<
  VisitAction,
  { from: EncounterStatus[]; to: EncounterStatus; message: string }
> = {
  start: { from: ['arrived'], to: 'in_progress', message: 'Only arrived patients can be started.' },
  hold: {
    from: ['in_progress'],
    to: 'on_hold',
    message: 'Only a consultation in progress can be put on hold.',
  },
  resume: { from: ['on_hold'], to: 'in_progress', message: 'Only a visit on hold can be resumed.' },
  complete: {
    from: ['in_progress', 'on_hold'],
    to: 'finished',
    message: 'Start the consultation before completing the visit.',
  },
  close_direct: { from: ['arrived'], to: 'finished', message: 'This visit is already closed.' },
  cancel: {
    from: ['arrived'],
    to: 'cancelled',
    message: 'Only visits not yet started can be cancelled.',
  },
  entered_in_error: {
    from: ['arrived'],
    to: 'entered_in_error',
    message: 'Only visits not yet started can be marked entered in error.',
  },
};

export const isOpenStatus = (s: EncounterStatus): boolean =>
  s === 'arrived' || s === 'in_progress' || s === 'on_hold';

/** R9-4: last day of the free follow-up window that starts on the visit date. */
export const followUpUntil = (serviceDate: string, days: number): string => {
  const d = new Date(`${serviceDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Visit category: a free follow-up, or a follow-up visit type, is a follow-up (R9-4). */
export const visitCategory = (
  freeFollowUp: boolean,
  visitTypeCategory: string | null,
): 'new' | 'follow_up' => (freeFollowUp || visitTypeCategory === 'follow_up' ? 'follow_up' : 'new');
