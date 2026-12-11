import { v7 } from 'uuid';

/** Time-ordered UUIDv7 for primary keys. */
export const newId = (): string => v7();
