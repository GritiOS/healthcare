import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, or } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import { memberships, users } from '../infrastructure/schema';

export interface StaffMember {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  status: string;
  isPrescriber: boolean;
  designation: string | null;
}

/** Read-only staff look-ups for other modules (public interface). Run inside the tenant's context. */
@Injectable()
export class StaffDirectory {
  async prescribers(db: Db, opts: { ids?: string[]; search?: string } = {}): Promise<StaffMember[]> {
    if (opts.ids && opts.ids.length === 0) return [];
    const term = opts.search ? `%${opts.search.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : undefined;
    return db
      .select({
        membershipId: memberships.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        status: memberships.status,
        isPrescriber: memberships.isPrescriber,
        designation: memberships.designation,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.isPrescriber, true),
          opts.ids ? inArray(memberships.id, opts.ids) : undefined,
          term ? or(ilike(users.name, term), ilike(users.email, term)) : undefined,
        ),
      )
      .orderBy(asc(users.name));
  }

  async member(db: Db, membershipId: string): Promise<StaffMember | null> {
    const [row] = await db
      .select({
        membershipId: memberships.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        status: memberships.status,
        isPrescriber: memberships.isPrescriber,
        designation: memberships.designation,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    return row ?? null;
  }
}
