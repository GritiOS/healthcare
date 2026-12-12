/** Tax on an amount before tax, rounded half up (as for bills). */
export const taxOn = (amountMinor: number, rateBp: number): number =>
  Math.floor((amountMinor * rateBp + 5000) / 10000);

/**
 * Whole units read from a free-text prescribed quantity ("10", "10 tablets", "1 strip" → 10, 10, 1);
 * null when it does not start with a number (PH-03).
 */
export const prescribedUnits = (quantity: string | null | undefined): number | null => {
  const m = /^\s*(\d{1,6})(?!\s*[./]\d)/.exec(quantity ?? '');
  return m ? Number(m[1]) : null;
};
