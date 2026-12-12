import { Injectable } from '@nestjs/common';
import type { Db } from '../../../platform/database';
import type { AppointmentRow, QueueRow } from '../infrastructure/schema';

export interface VisitOpenRequest {
  queue: QueueRow;
  appointment: AppointmentRow | null;
  visitTypeId: string | null;
  reason: string | null;
}

/** Implemented by the OPD module (Phase 09). */
export interface VisitPort {
  /** Opens the visit for a new token and returns its id. */
  open(db: Db, tenantId: string, request: VisitOpenRequest): Promise<string>;
  /** Whether the visit is still open (arrived, in progress or on hold). */
  isOpen(db: Db, encounterId: string): Promise<boolean>;
}

/**
 * Check-in and walk-in open a visit in the same transaction (Phase 09 scope 2). The OPD module registers its
 * port here, so appointments does not depend on OPD.
 */
@Injectable()
export class VisitHooks {
  private port?: VisitPort;

  register(port: VisitPort): void {
    this.port = port;
  }

  open(db: Db, tenantId: string, request: VisitOpenRequest): Promise<string | null> {
    return this.port ? this.port.open(db, tenantId, request) : Promise.resolve(null);
  }

  isOpen(db: Db, encounterId: string): Promise<boolean> {
    return this.port ? this.port.isOpen(db, encounterId) : Promise.resolve(true);
  }
}
