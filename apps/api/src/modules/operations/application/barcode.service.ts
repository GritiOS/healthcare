import { Injectable } from '@nestjs/common';
import type { BarcodeLookup } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AccessService } from '../../../platform/authorization';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';

/**
 * R16-53 barcode scanning: what a scanned code (keyboard-wedge scanner) is in a store: a medicine by its barcode,
 * with the batch to use first (earliest expiry with stock, not blocked or expired), or a batch by its number.
 */
@Injectable()
export class BarcodeService {
  constructor(private readonly access: AccessService) {}

  async lookup(db: Db, storeId: string, code: string): Promise<BarcodeLookup> {
    const [store] = (
      await db.execute<{ branch_id: string }>(
        sql`SELECT branch_id::text FROM app.stores WHERE id = ${storeId}::uuid`,
      )
    ).rows;
    if (!store) throw Errors.notFound('Store');
    const chain = await this.access.chain(db, 'branch', store.branch_id);
    if (!chain) throw Errors.notFound('Store');
    this.access.assert('stock:view', chain, 'Store');
    const value = code.trim();
    const batchOf = (rows: Record<string, unknown>[]) =>
      rows[0]
        ? {
            id: String(rows[0].id),
            batchNo: String(rows[0].batch_no),
            expiryDate: (rows[0].expiry_date as string | null) ?? null,
            available: Number(rows[0].quantity),
          }
        : null;
    const [medicine] = (
      await db.execute<{ id: string; name: string }>(
        sql`SELECT id::text, generic_name || coalesce(' ' || strength, '') || coalesce(' (' || brand_name || ')', '') AS name
              FROM app.medicines WHERE barcode = ${value} AND is_active`,
      )
    ).rows;
    if (medicine) {
      const batches = await db.execute<Record<string, unknown>>(
        sql`SELECT id::text, batch_no, expiry_date::text, quantity FROM app.stock_batches
             WHERE store_id = ${storeId}::uuid AND medicine_id = ${medicine.id}::uuid AND quantity > 0 AND NOT blocked
               AND expiry_date >= current_date ORDER BY expiry_date, batch_no LIMIT 1`,
      );
      return { match: 'medicine', medicine, batch: batchOf(batches.rows) };
    }
    const batch = await db.execute<Record<string, unknown>>(
      sql`SELECT b.id::text, b.batch_no, b.expiry_date::text, b.quantity, m.id::text AS medicine_id,
                 m.generic_name || coalesce(' ' || m.strength, '') || coalesce(' (' || m.brand_name || ')', '') AS name
            FROM app.stock_batches b JOIN app.medicines m ON m.id = b.medicine_id
           WHERE b.store_id = ${storeId}::uuid AND upper(b.batch_no) = upper(${value}) ORDER BY b.expiry_date LIMIT 1`,
    );
    if (batch.rows[0])
      return {
        match: 'batch',
        medicine: { id: String(batch.rows[0].medicine_id), name: String(batch.rows[0].name) },
        batch: batchOf(batch.rows),
      };
    return { match: 'none', medicine: null, batch: null };
  }
}
