import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { importMedicinesSchema, importServicesSchema, importTariffsSchema } from '@hms/contracts';
import { inArray, sql } from 'drizzle-orm';
import { AccessService } from '../../../platform/authorization';
import { Db } from '../../../platform/database';
import { AppError, Errors, FieldError } from '../../../platform/http';
import { patientCategories, serviceCategories, services, taxCodes } from '../infrastructure/schema';
import { MastersService } from './masters.service';
import { TariffsService } from './tariffs.service';

type ServiceRows = z.infer<typeof importServicesSchema>['rows'];
type MedicineRows = z.infer<typeof importMedicinesSchema>['rows'];
type TariffRows = z.infer<typeof importTariffsSchema>['rows'];
type CodeTable = typeof serviceCategories | typeof taxCodes | typeof services | typeof patientCategories;

const MAX_REPORTED = 50;

/**
 * CSV imports (MD-10), parsed in the browser and sent as JSON rows. All or nothing: every reference is checked first
 * and errors are reported per row as `rows.{i}.{field}`; the first failing write rolls the whole import back.
 */
@Injectable()
export class ImportsService {
  constructor(
    private readonly masters: MastersService,
    private readonly tariffService: TariffsService,
    private readonly access: AccessService,
  ) {}

  private async codeMap(db: Db, table: CodeTable, codes: (string | undefined)[]) {
    const wanted = [...new Set(codes.filter((c): c is string => !!c))];
    if (!wanted.length) return new Map<string, { id: string; isActive: boolean }>();
    const rows = await db
      .select({ id: table.id, code: table.code, isActive: table.isActive })
      .from(table as typeof services)
      .where(inArray(table.code, wanted));
    return new Map(rows.map((r) => [r.code.toUpperCase(), { id: r.id, isActive: r.isActive }]));
  }

  private lookup(
    map: Map<string, { id: string; isActive: boolean }>,
    code: string | undefined,
    field: string,
    noun: string,
    errors: FieldError[],
  ) {
    if (!code) return undefined;
    const hit = map.get(code.toUpperCase());
    if (!hit?.isActive)
      errors.push({ field, code: 'not_found', message: `${noun} ${code} not found or inactive.` });
    return hit?.id;
  }

  private fail(errors: FieldError[]): never {
    throw Errors.validation(
      errors.slice(0, MAX_REPORTED),
      errors.length > MAX_REPORTED
        ? `${errors.length} problems; the first ${MAX_REPORTED} are listed.`
        : 'Nothing was imported.',
    );
  }

  private duplicates(keys: string[], field: string, errors: FieldError[]) {
    const seen = new Map<string, number>();
    keys.forEach((k, i) => {
      const first = seen.get(k);
      if (first !== undefined)
        errors.push({
          field: `rows.${i}.${field}`,
          code: 'duplicate',
          message: `Same as row ${first + 1} in this file.`,
        });
      else seen.set(k, i);
    });
  }

  /** Runs row writes; the first failure is reported against its row and aborts the import. */
  private async each<T>(rows: T[], write: (row: T, i: number) => Promise<unknown>) {
    for (const [i, row] of rows.entries()) {
      try {
        await write(row, i);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        const field = typeof e.extensions?.field === 'string' ? e.extensions.field : undefined;
        if (e.errors?.length)
          throw Errors.validation(
            e.errors.map((f) => ({
              ...f,
              field: f.field.startsWith('rows.') ? f.field : `rows.${i}.${f.field}`,
            })),
          );
        if (e.type === 'conflict')
          throw Errors.validation([
            {
              field: `rows.${i}.${field ?? 'code'}`,
              code: 'conflict',
              message: e.detail ?? 'Already exists.',
            },
          ]);
        throw e;
      }
    }
    return { created: rows.length };
  }

  async services(db: Db, tenantId: string, rows: ServiceRows) {
    this.access.assertOrganization('master:edit');
    const errors: FieldError[] = [];
    this.duplicates(
      rows.map((r) => r.code),
      'code',
      errors,
    );
    const cats = await this.codeMap(
      db,
      serviceCategories,
      rows.map((r) => r.categoryCode),
    );
    const taxes = await this.codeMap(
      db,
      taxCodes,
      rows.map((r) => r.taxCode),
    );
    const inputs = rows.map(({ categoryCode, taxCode, ...rest }, i) => ({
      ...rest,
      categoryId: this.lookup(cats, categoryCode, `rows.${i}.categoryCode`, 'Category', errors),
      taxCodeId: this.lookup(taxes, taxCode, `rows.${i}.taxCode`, 'Tax code', errors),
    }));
    if (errors.length) this.fail(errors);
    return this.each(inputs, (input) => this.masters.create(db, tenantId, 'services', input));
  }

  async medicines(db: Db, tenantId: string, rows: MedicineRows) {
    this.access.assertOrganization('master:edit');
    const errors: FieldError[] = [];
    this.duplicates(
      rows.map((r) =>
        [r.genericName, r.brandName ?? '', r.dosageForm, r.strength ?? ''].join('|').toLowerCase(),
      ),
      'genericName',
      errors,
    );
    const taxes = await this.codeMap(
      db,
      taxCodes,
      rows.map((r) => r.taxCode),
    );
    const inputs = rows.map(({ taxCode, ...rest }, i) => ({
      ...rest,
      taxCodeId: this.lookup(taxes, taxCode, `rows.${i}.taxCode`, 'Tax code', errors),
    }));
    if (errors.length) this.fail(errors);
    return this.each(inputs, (input) => this.masters.create(db, tenantId, 'medicines', input));
  }

  async tariffs(db: Db, tenantId: string, rows: TariffRows) {
    const errors: FieldError[] = [];
    const svc = await this.codeMap(
      db,
      services,
      rows.map((r) => r.serviceCode),
    );
    const cats = await this.codeMap(
      db,
      patientCategories,
      rows.map((r) => r.patientCategoryCode),
    );
    const scopeIds = await this.scopeCodes(db, rows);
    const inputs = rows.map((r, i) => {
      let scopeId: string | undefined;
      if (r.scopeType === 'organization') {
        if (r.scopeCode)
          errors.push({
            field: `rows.${i}.scopeCode`,
            code: 'unexpected',
            message: 'Leave empty for organization prices.',
          });
      } else if (!r.scopeCode) {
        errors.push({
          field: `rows.${i}.scopeCode`,
          code: 'required',
          message: `Enter the ${r.scopeType} code.`,
        });
      } else {
        scopeId = scopeIds.get(`${r.scopeType}:${r.scopeCode.toUpperCase()}`);
        if (!scopeId)
          errors.push({
            field: `rows.${i}.scopeCode`,
            code: 'not_found',
            message: `No ${r.scopeType} with code ${r.scopeCode}.`,
          });
      }
      return {
        serviceId: this.lookup(svc, r.serviceCode, `rows.${i}.serviceCode`, 'Service', errors)!,
        scopeType: r.scopeType,
        scopeId,
        patientCategoryId: this.lookup(
          cats,
          r.patientCategoryCode,
          `rows.${i}.patientCategoryCode`,
          'Patient category',
          errors,
        ),
        amountMinor: r.amountMinor,
        effectiveFrom: r.effectiveFrom,
      };
    });
    this.duplicates(
      rows.map((r) =>
        [r.serviceCode, r.scopeType, r.scopeCode ?? '', r.patientCategoryCode ?? '', r.effectiveFrom ?? '']
          .join('|')
          .toUpperCase(),
      ),
      'serviceCode',
      errors,
    );
    if (errors.length) this.fail(errors);
    return this.each(inputs, (input, i) => this.tariffService.create(db, tenantId, input, `rows.${i}`));
  }

  private async scopeCodes(db: Db, rows: TariffRows) {
    const map = new Map<string, string>();
    for (const type of ['hospital', 'branch'] as const) {
      const codes = [
        ...new Set(
          rows.filter((r) => r.scopeType === type && r.scopeCode).map((r) => r.scopeCode!.toLowerCase()),
        ),
      ];
      if (!codes.length) continue;
      const table = type === 'hospital' ? sql`app.hospitals` : sql`app.branches`;
      const { rows: found } = await db.execute<{ id: string; code: string }>(
        sql`SELECT id, code FROM ${table} WHERE lower(code) IN (${sql.join(
          codes.map((c) => sql`${c}`),
          sql`, `,
        )})`,
      );
      for (const f of found) map.set(`${type}:${f.code.toUpperCase()}`, f.id);
    }
    return map;
  }
}
