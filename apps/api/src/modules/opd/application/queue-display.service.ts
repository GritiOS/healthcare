import { Injectable } from '@nestjs/common';
import type { QueueDisplay } from '@hms/contracts';
import { Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { QueueService } from '../../appointments';
import { EncountersService } from './encounters.service';
import { OpdSource } from './opd-source';

/** Waiting-room board: token numbers and doctor names only, never patient data (R9-10, OP-12). */
@Injectable()
export class QueueDisplayService {
  constructor(
    private readonly queue: QueueService,
    private readonly encounters: EncountersService,
    private readonly entitlements: EntitlementService,
    private readonly source: OpdSource,
  ) {}

  async board(db: Db, tenantId: string, q: { branchId: string; doctorId?: string }): Promise<QueueDisplay> {
    await this.encounters.assertBranch(db, q.branchId, 'encounter:view');
    await this.entitlements.assertFeature(db, tenantId, 'queue_display');
    const branch = await this.source.branch(db, q.branchId);
    const { date, data } = await this.queue.entries(db, tenantId, q);
    const doctors = new Map<string, QueueDisplay['doctors'][number]>();
    for (const e of data) {
      if (e.status !== 'waiting' && e.status !== 'called') continue;
      const d = doctors.get(e.doctor.id) ?? {
        id: e.doctor.id,
        name: e.doctor.name,
        calling: [],
        next: [],
        waiting: 0,
      };
      if (e.status === 'called') d.calling.push(e.token);
      else {
        d.waiting += 1;
        if (d.next.length < 5) d.next.push(e.token);
      }
      doctors.set(e.doctor.id, d);
    }
    return {
      branchName: branch?.name ?? '',
      date,
      generatedAt: new Date().toISOString(),
      doctors: [...doctors.values()].sort((a, b) => a.name.localeCompare(b.name)),
    };
  }
}
