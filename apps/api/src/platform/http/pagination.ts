import { Errors } from './app-error';

/** Opaque cursor over time-ordered UUIDv7 primary keys. */
export const Cursor = {
  encode(lastId: string): string {
    return Buffer.from(JSON.stringify({ id: lastId })).toString('base64url');
  },
  decode(cursor: string | undefined): string | undefined {
    if (!cursor) return undefined;
    try {
      const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { id?: unknown };
      if (typeof parsed.id === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.id)) return parsed.id;
    } catch {
      // fall through
    }
    throw Errors.badRequest('Invalid cursor.');
  },
};

export function page<T extends { id: string }>(rows: T[], limit: number) {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  return { data, page: { nextCursor: hasMore && last ? Cursor.encode(last.id) : null, limit } };
}
