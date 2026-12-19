import { z } from 'zod';
import { entityCodeSchema, nameSchema, pageSchema, reasonSchema, timestampsSchema } from './common';

/**
 * Master data (Phase 06, docs/phases/PHASE_06_MASTER_DATA.md). Organization masters are created once for the
 * organization; tariffs can be overridden per hospital or branch. Nothing clinical is seeded (MD-11).
 */

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();
const nullableText = (max: number) => z.string().trim().min(1).max(max).nullable();
const partialUpdate = <T extends z.ZodRawShape>(shape: T) =>
  z
    .strictObject(shape)
    .partial()
    .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');

const masterBase = z.object({ id: z.string(), isActive: z.boolean() }).extend(timestampsSchema.shape);

export const masterListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type MasterListQuery = z.infer<typeof masterListQuerySchema>;

export const deactivateSchema = z.object({ reason: reasonSchema });

/** Masters handled by the generic master endpoints `/api/v1/masters/{resource}`. */
export const MASTER_RESOURCES = [
  'specialties',
  'service-categories',
  'patient-categories',
  'tax-codes',
  'services',
  'visit-types',
  'medicines',
  'diagnosis-terms',
] as const;
export type MasterResource = (typeof MASTER_RESOURCES)[number];

// ------------------------------------------------------------------------------------------- code + name masters
export const createCodeNameSchema = z.object({ code: entityCodeSchema, name: nameSchema });
export const updateCodeNameSchema = partialUpdate({ name: nameSchema });
export const codeNameMasterSchema = masterBase.extend({ code: z.string(), name: z.string() });
export type CodeNameMaster = z.infer<typeof codeNameMasterSchema>;

// ----------------------------------------------------------------------------------------------------- tax codes
const rateBpSchema = z.number().int().min(0).max(10000);
const sacHsnSchema = z
  .string()
  .trim()
  .regex(/^[0-9]{4,8}$/, 'SAC/HSN codes have 4–8 digits.');
export const createTaxCodeSchema = z.object({
  code: entityCodeSchema,
  name: nameSchema,
  rateBp: rateBpSchema,
  sacHsn: sacHsnSchema.optional(),
});
export const updateTaxCodeSchema = partialUpdate({
  name: nameSchema,
  rateBp: rateBpSchema,
  sacHsn: sacHsnSchema.nullable(),
});
export const taxCodeSchema = masterBase.extend({
  code: z.string(),
  name: z.string(),
  rateBp: z.number().int(),
  sacHsn: z.string().nullable(),
});
export type TaxCode = z.infer<typeof taxCodeSchema>;

// ------------------------------------------------------------------------------------------------------ services
export const serviceKindSchema = z.enum([
  'consultation',
  'procedure',
  'lab',
  'radiology',
  'bed',
  'package',
  'other',
]);
export type ServiceKind = z.infer<typeof serviceKindSchema>;
const serviceFields = {
  name: nameSchema,
  kind: serviceKindSchema,
  categoryId: z.uuid(),
  taxCodeId: z.uuid(),
  unit: z.string().trim().min(1).max(30),
  sampleType: z.string().trim().min(1).max(100),
  modality: z.string().trim().min(1).max(100),
  resultUnit: z.string().trim().min(1).max(50),
  referenceRange: z.string().trim().min(1).max(500),
  turnaroundHours: z.number().int().min(0).max(2160),
};
export const createServiceSchema = z.object({
  code: entityCodeSchema,
  name: serviceFields.name,
  kind: serviceFields.kind,
  categoryId: serviceFields.categoryId,
  taxCodeId: serviceFields.taxCodeId.optional(),
  unit: serviceFields.unit.default('each'),
  sampleType: serviceFields.sampleType.optional(),
  modality: serviceFields.modality.optional(),
  resultUnit: serviceFields.resultUnit.optional(),
  referenceRange: serviceFields.referenceRange.optional(),
  turnaroundHours: serviceFields.turnaroundHours.optional(),
});
export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export const updateServiceSchema = partialUpdate({
  name: serviceFields.name,
  categoryId: serviceFields.categoryId,
  taxCodeId: serviceFields.taxCodeId.nullable(),
  unit: serviceFields.unit,
  sampleType: serviceFields.sampleType.nullable(),
  modality: serviceFields.modality.nullable(),
  resultUnit: serviceFields.resultUnit.nullable(),
  referenceRange: serviceFields.referenceRange.nullable(),
  turnaroundHours: serviceFields.turnaroundHours.nullable(),
});
export const serviceSchema = masterBase.extend({
  code: z.string(),
  name: z.string(),
  kind: serviceKindSchema,
  categoryId: z.string(),
  taxCodeId: z.string().nullable(),
  unit: z.string(),
  sampleType: z.string().nullable(),
  modality: z.string().nullable(),
  resultUnit: z.string().nullable(),
  referenceRange: z.string().nullable(),
  turnaroundHours: z.number().int().nullable(),
});
export type Service = z.infer<typeof serviceSchema>;

// --------------------------------------------------------------------------------------------------- visit types
export const visitCategorySchema = z.enum([
  'new',
  'follow_up',
  'emergency',
  'teleconsultation',
  'procedure',
  'other',
]);
export const createVisitTypeSchema = z.object({
  code: entityCodeSchema,
  name: nameSchema,
  category: visitCategorySchema,
  defaultMinutes: z.number().int().min(5).max(480),
  followUpDays: z.number().int().min(1).max(365).optional(),
  serviceId: z.uuid().optional(),
});
export const updateVisitTypeSchema = partialUpdate({
  name: nameSchema,
  category: visitCategorySchema,
  defaultMinutes: z.number().int().min(5).max(480),
  followUpDays: z.number().int().min(1).max(365).nullable(),
  serviceId: z.uuid().nullable(),
});
export const visitTypeSchema = masterBase.extend({
  code: z.string(),
  name: z.string(),
  category: visitCategorySchema,
  defaultMinutes: z.number().int(),
  followUpDays: z.number().int().nullable(),
  serviceId: z.string().nullable(),
});
export type VisitType = z.infer<typeof visitTypeSchema>;

// ----------------------------------------------------------------------------------------- terminology references
/** A code chosen from a published code-system version; the server stores code, version and display (MD-07). */
export const codeReferenceInputSchema = z.object({
  versionId: z.uuid(),
  code: z.string().trim().min(1).max(40),
});
export const codeReferenceSchema = z.object({
  system: z.string(),
  versionId: z.string(),
  versionLabel: z.string(),
  code: z.string(),
  display: z.string(),
});
export type CodeReference = z.infer<typeof codeReferenceSchema>;

// ----------------------------------------------------------------------------------------------------- medicines
export const dosageFormSchema = z.enum([
  'tablet',
  'capsule',
  'syrup',
  'suspension',
  'injection',
  'infusion',
  'ointment',
  'cream',
  'gel',
  'drops',
  'inhaler',
  'spray',
  'suppository',
  'powder',
  'patch',
  'other',
]);
export const routeSchema = z.enum([
  'oral',
  'iv',
  'im',
  'sc',
  'topical',
  'inhalation',
  'nasal',
  'ophthalmic',
  'otic',
  'rectal',
  'vaginal',
  'sublingual',
  'transdermal',
  'other',
]);
export const drugScheduleSchema = z.enum(['none', 'G', 'H', 'H1', 'X', 'narcotic']);
export const createMedicineSchema = z.object({
  genericName: nameSchema,
  brandName: optionalText(200),
  dosageForm: dosageFormSchema,
  strength: optionalText(100),
  route: routeSchema.optional(),
  manufacturer: optionalText(200),
  schedule: drugScheduleSchema.default('none'),
  taxCodeId: z.uuid().optional(),
  reference: codeReferenceInputSchema.optional(),
  /** Phase 16E: the manufacturer's barcode (GTIN/EAN), scanned at counters and stores. */
  barcode: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z-]{4,40}$/, 'Letters, digits and hyphens, 4 to 40.')
    .optional(),
});
export type CreateMedicineInput = z.infer<typeof createMedicineSchema>;
export const updateMedicineSchema = partialUpdate({
  brandName: nullableText(200),
  route: routeSchema.nullable(),
  manufacturer: nullableText(200),
  schedule: drugScheduleSchema,
  taxCodeId: z.uuid().nullable(),
  reference: codeReferenceInputSchema.nullable(),
  barcode: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z-]{4,40}$/, 'Letters, digits and hyphens, 4 to 40.')
    .nullable(),
});
export const medicineSchema = masterBase.extend({
  genericName: z.string(),
  brandName: z.string().nullable(),
  dosageForm: dosageFormSchema,
  strength: z.string().nullable(),
  route: routeSchema.nullable(),
  manufacturer: z.string().nullable(),
  schedule: drugScheduleSchema,
  taxCodeId: z.string().nullable(),
  reference: codeReferenceSchema.nullable(),
  barcode: z.string().nullable(),
});
export type Medicine = z.infer<typeof medicineSchema>;

// ----------------------------------------------------------------------------------------------- diagnosis terms
export const createDiagnosisTermSchema = z.object({
  display: z.string().trim().min(2).max(300),
  reference: codeReferenceInputSchema.optional(),
});
export const updateDiagnosisTermSchema = partialUpdate({ reference: codeReferenceInputSchema.nullable() });
export const diagnosisTermSchema = masterBase.extend({
  display: z.string(),
  reference: codeReferenceSchema.nullable(),
});
export type DiagnosisTerm = z.infer<typeof diagnosisTermSchema>;

/** Create/update schema and response per generic master resource (used by the API and web forms). */
export const MASTER_SCHEMAS = {
  specialties: { create: createCodeNameSchema, update: updateCodeNameSchema, item: codeNameMasterSchema },
  'service-categories': {
    create: createCodeNameSchema,
    update: updateCodeNameSchema,
    item: codeNameMasterSchema,
  },
  'patient-categories': {
    create: createCodeNameSchema,
    update: updateCodeNameSchema,
    item: codeNameMasterSchema,
  },
  'tax-codes': { create: createTaxCodeSchema, update: updateTaxCodeSchema, item: taxCodeSchema },
  services: { create: createServiceSchema, update: updateServiceSchema, item: serviceSchema },
  'visit-types': { create: createVisitTypeSchema, update: updateVisitTypeSchema, item: visitTypeSchema },
  medicines: { create: createMedicineSchema, update: updateMedicineSchema, item: medicineSchema },
  'diagnosis-terms': {
    create: createDiagnosisTermSchema,
    update: updateDiagnosisTermSchema,
    item: diagnosisTermSchema,
  },
} as const satisfies Record<MasterResource, { create: z.ZodType; update: z.ZodType; item: z.ZodType }>;

export const masterPageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), page: pageSchema });

// --------------------------------------------------------------------------------------------------------- tariffs
export const tariffScopeTypeSchema = z.enum(['organization', 'hospital', 'branch']);
export const createTariffSchema = z.object({
  serviceId: z.uuid(),
  scopeType: tariffScopeTypeSchema,
  /** Omitted for organization scope. */
  scopeId: z.uuid().optional(),
  patientCategoryId: z.uuid().optional(),
  amountMinor: z.number().int().min(0).max(100_000_000_00),
  effectiveFrom: z.iso.datetime().optional(),
});
export type CreateTariffInput = z.infer<typeof createTariffSchema>;
export const tariffSchema = z.object({
  id: z.string(),
  serviceId: z.string(),
  scopeType: tariffScopeTypeSchema,
  scopeId: z.string(),
  patientCategoryId: z.string().nullable(),
  amountMinor: z.number().int(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
  createdAt: z.string(),
});
export type Tariff = z.infer<typeof tariffSchema>;
export const tariffListQuerySchema = z.object({
  serviceId: z.uuid().optional(),
  scopeType: tariffScopeTypeSchema.optional(),
  scopeId: z.uuid().optional(),
  current: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(true),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export const tariffListSchema = z.object({ data: z.array(tariffSchema) });
export const tariffResolveQuerySchema = z.object({
  serviceId: z.uuid(),
  branchId: z.uuid(),
  patientCategoryId: z.uuid().optional(),
  at: z.iso.datetime().optional(),
});
export const tariffResolutionSchema = z.object({ tariff: tariffSchema.nullable() });

// ------------------------------------------------------------------------------------------------ doctor profiles
export const putDoctorProfileSchema = z.object({
  registrationCouncil: optionalText(150),
  registrationNumber: optionalText(50),
  qualifications: optionalText(500),
  primarySpecialtyId: z.uuid().optional(),
  specialtyIds: z.array(z.uuid()).max(20).default([]),
  departmentIds: z.array(z.uuid()).max(50).default([]),
  consultationMinutes: z.number().int().min(5).max(240).default(15),
  /** The doctor appears on the public booking page (Phase 08, R8-2). */
  onlineBooking: z.boolean().default(false),
});
export type PutDoctorProfileInput = z.infer<typeof putDoctorProfileSchema>;
export const doctorSchema = z.object({
  membershipId: z.string(),
  name: z.string(),
  email: z.string(),
  status: z.string(),
  designation: z.string().nullable(),
  profile: z
    .object({
      registrationCouncil: z.string().nullable(),
      registrationNumber: z.string().nullable(),
      qualifications: z.string().nullable(),
      primarySpecialtyId: z.string().nullable(),
      specialtyIds: z.array(z.string()),
      departmentIds: z.array(z.string()),
      consultationMinutes: z.number().int(),
      onlineBooking: z.boolean(),
      version: z.number().int(),
    })
    .nullable(),
});
export type Doctor = z.infer<typeof doctorSchema>;
export const doctorListQuerySchema = z.object({
  specialtyId: z.uuid().optional(),
  departmentId: z.uuid().optional(),
  branchId: z.uuid().optional(),
  search: z.string().trim().max(100).optional(),
});
export const doctorListSchema = z.object({ data: z.array(doctorSchema) });

// ---------------------------------------------------------------------------------- hours, holidays, availability
const timeSchema = z
  .string()
  .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use 24-hour time, for example 09:30.');
const dateSchema = z.iso.date();
export const weekdaySchema = z.number().int().min(1).max(7); // ISO: 1 = Monday … 7 = Sunday
const sessionShape = z
  .object({ weekday: weekdaySchema, opensAt: timeSchema, closesAt: timeSchema })
  .refine((s) => s.closesAt > s.opensAt, {
    path: ['closesAt'],
    message: 'Closing time must be after opening time.',
  });
export const putBranchHoursSchema = z.object({ sessions: z.array(sessionShape).max(70) });
export type PutBranchHoursInput = z.infer<typeof putBranchHoursSchema>;
export const branchHoursSchema = z.object({
  branchId: z.string(),
  sessions: z.array(z.object({ weekday: z.number().int(), opensAt: z.string(), closesAt: z.string() })),
});

export const createHolidaySchema = z.object({ date: dateSchema, name: nameSchema });
export const holidaySchema = z.object({
  id: z.string(),
  branchId: z.string(),
  date: z.string(),
  name: z.string(),
});
export type Holiday = z.infer<typeof holidaySchema>;
export const holidayListQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
export const holidayListSchema = z.object({ data: z.array(holidaySchema) });

const availabilityShape = z
  .object({
    branchId: z.uuid(),
    weekday: weekdaySchema,
    startsAt: timeSchema,
    endsAt: timeSchema,
    slotMinutes: z.number().int().min(5).max(240),
    validFrom: dateSchema,
    validTo: dateSchema.optional(),
  })
  .refine((a) => a.endsAt > a.startsAt, { path: ['endsAt'], message: 'End time must be after start time.' })
  .refine((a) => !a.validTo || a.validTo >= a.validFrom, {
    path: ['validTo'],
    message: 'Must be on or after the start date.',
  });
export const putAvailabilitySchema = z.object({ rows: z.array(availabilityShape).max(100) });
export type PutAvailabilityInput = z.infer<typeof putAvailabilitySchema>;
export const availabilitySchema = z.object({
  membershipId: z.string(),
  rows: z.array(
    z.object({
      id: z.string(),
      branchId: z.string(),
      weekday: z.number().int(),
      startsAt: z.string(),
      endsAt: z.string(),
      slotMinutes: z.number().int(),
      validFrom: z.string(),
      validTo: z.string().nullable(),
    }),
  ),
});

// ---------------------------------------------------------------------------------------------- clinical templates
export const templateFieldTypeSchema = z.enum([
  'text',
  'textarea',
  'number',
  'select',
  'multiselect',
  'checkbox',
  'date',
]);
const slugSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores.');
export const templateFieldSchema = z
  .object({
    id: slugSchema,
    label: z.string().trim().min(1).max(200),
    type: templateFieldTypeSchema,
    required: z.boolean().default(false),
    help: z.string().trim().max(300).optional(),
    unit: z.string().trim().max(30).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  })
  .refine((f) => !['select', 'multiselect'].includes(f.type) || (f.options?.length ?? 0) >= 2, {
    path: ['options'],
    message: 'Lists need at least two options.',
  })
  .refine((f) => f.min === undefined || f.max === undefined || f.min <= f.max, {
    path: ['max'],
    message: 'Maximum must not be below minimum.',
  });
export type TemplateField = z.infer<typeof templateFieldSchema>;
export const templateDefinitionSchema = z
  .object({
    sections: z
      .array(
        z.object({
          id: slugSchema,
          title: z.string().trim().min(1).max(200),
          fields: z.array(templateFieldSchema).max(100),
        }),
      )
      .max(50),
  })
  .superRefine((d, ctx) => {
    const ids = new Set<string>();
    d.sections.forEach((s, si) => {
      if (ids.has(s.id))
        ctx.addIssue({ code: 'custom', path: ['sections', si, 'id'], message: 'Duplicate id.' });
      ids.add(s.id);
      const fids = new Set<string>();
      s.fields.forEach((f, fi) => {
        if (fids.has(f.id))
          ctx.addIssue({
            code: 'custom',
            path: ['sections', si, 'fields', fi, 'id'],
            message: 'Duplicate id.',
          });
        fids.add(f.id);
      });
    });
  });
export type TemplateDefinition = z.infer<typeof templateDefinitionSchema>;
export const templateKindSchema = z.enum([
  'history',
  'examination',
  'assessment',
  'procedure_note',
  'nursing',
  'other',
]);
export const createClinicalTemplateSchema = z.object({
  code: entityCodeSchema,
  name: nameSchema,
  kind: templateKindSchema,
  specialtyId: z.uuid().optional(),
  departmentId: z.uuid().optional(),
});
export const updateClinicalTemplateSchema = partialUpdate({
  name: nameSchema,
  specialtyId: z.uuid().nullable(),
  departmentId: z.uuid().nullable(),
});
export const putTemplateDefinitionSchema = z.object({ definition: templateDefinitionSchema });
export const templateVersionSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  status: z.enum(['draft', 'published', 'retired']),
  definition: templateDefinitionSchema,
  publishedAt: z.string().nullable(),
  version: z.number().int(),
});
export type TemplateVersion = z.infer<typeof templateVersionSchema>;
export const clinicalTemplateSchema = masterBase.extend({
  code: z.string(),
  name: z.string(),
  kind: templateKindSchema,
  specialtyId: z.string().nullable(),
  departmentId: z.string().nullable(),
  versions: z.array(templateVersionSchema),
});
export type ClinicalTemplate = z.infer<typeof clinicalTemplateSchema>;
export const templateListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  kind: templateKindSchema.optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export const clinicalTemplateListSchema = z.object({ data: z.array(clinicalTemplateSchema) });

// ----------------------------------------------------------------------------------------------------- terminology
export const codeSystemVersionSchema = z.object({
  id: z.string(),
  systemCode: z.string(),
  label: z.string(),
  status: z.enum(['draft', 'published', 'superseded']),
  sourceNote: z.string().nullable(),
  codeCount: z.number().int(),
  publishedAt: z.string().nullable(),
  createdAt: z.string(),
  version: z.number().int(),
});
export type CodeSystemVersion = z.infer<typeof codeSystemVersionSchema>;
export const codeSystemSchema = z.object({
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  licenceNote: z.string().nullable(),
  versions: z.array(codeSystemVersionSchema),
});
export type CodeSystem = z.infer<typeof codeSystemSchema>;
export const codeSystemListSchema = z.object({ data: z.array(codeSystemSchema) });
export const createCodeSystemVersionSchema = z.object({
  label: z.string().trim().min(1).max(50),
  sourceNote: z.string().trim().min(3).max(500),
});
export const importCodesSchema = z.object({
  codes: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(40),
        display: z.string().trim().min(1).max(500),
        parentCode: z.string().trim().min(1).max(40).optional(),
      }),
    )
    .min(1)
    .max(5000),
});
export const codeSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  versionId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const codeSearchResultSchema = z.object({
  version: codeSystemVersionSchema.nullable(),
  data: z.array(z.object({ code: z.string(), display: z.string(), parentCode: z.string().nullable() })),
});

// ------------------------------------------------------------------------------------------------------ numbering
export const DOCUMENT_TYPES = [
  'patient',
  'appointment',
  'visit',
  'prescription',
  'lab_order',
  'service_order',
  'specimen',
  'bill',
  'receipt',
  'credit_note',
  'refund',
  'deposit',
  'pharmacy_bill',
  'purchase_order',
  'goods_receipt',
  'purchase_return',
  'stock_adjustment',
  'admission',
  'ward_supply',
  'preauth',
  'claim',
  'surgery',
  'ot_supply',
  'indent',
  'stock_transfer',
  'asset',
  'asset_ticket',
  'ambulance_trip',
  'employee',
  'payroll_run',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
const KNOWN_TOKENS = ['SEQ', 'YYYY', 'YY', 'MM', 'FY', 'HOSPITAL', 'BRANCH'];
export const numberingFormatSchema = z
  .object({
    template: z.string().trim().min(3).max(60),
    reset: z.enum(['never', 'yearly', 'financial_year', 'monthly']),
    series: z.enum(['organization', 'hospital', 'branch']),
  })
  .superRefine((f, ctx) => {
    const tokens = [...f.template.matchAll(/\{([A-Z]+)(?::(\d{1,2}))?\}/g)].map((m) => m[1]!);
    const unknown = tokens.filter((t) => !KNOWN_TOKENS.includes(t));
    if (unknown.length)
      ctx.addIssue({ code: 'custom', path: ['template'], message: `Unknown placeholder {${unknown[0]}}.` });
    if (!tokens.includes('SEQ'))
      ctx.addIssue({
        code: 'custom',
        path: ['template'],
        message: 'The format must contain {SEQ} or {SEQ:n}.',
      });
    const hasYear = tokens.some((t) => ['YYYY', 'YY', 'FY'].includes(t));
    const ok =
      f.reset === 'never' ||
      (f.reset === 'yearly' && tokens.some((t) => t === 'YYYY' || t === 'YY')) ||
      (f.reset === 'financial_year' && tokens.includes('FY')) ||
      (f.reset === 'monthly' && hasYear && tokens.includes('MM'));
    if (!ok)
      ctx.addIssue({
        code: 'custom',
        path: ['template'],
        message:
          'When numbering restarts, the format must contain the period (year, month or {FY}) so numbers never repeat.',
      });
    if (f.series === 'organization' && tokens.includes('BRANCH'))
      ctx.addIssue({
        code: 'custom',
        path: ['template'],
        message: '{BRANCH} only works with a branch series.',
      });
  });
export type NumberingFormat = z.infer<typeof numberingFormatSchema>;
export const numberingPreviewQuerySchema = z.object({
  documentType: z.enum(DOCUMENT_TYPES),
  branchId: z.uuid(),
});
export const numberingPreviewSchema = z.object({
  documentType: z.string(),
  next: z.string(),
  format: numberingFormatSchema,
});

// --------------------------------------------------------------------------------------------------------- imports
export const IMPORT_MAX_ROWS = 2000;
export const importServicesSchema = z.object({
  rows: z
    .array(
      createServiceSchema
        .omit({ categoryId: true, taxCodeId: true })
        .extend({ categoryCode: entityCodeSchema, taxCode: entityCodeSchema.optional() }),
    )
    .min(1)
    .max(IMPORT_MAX_ROWS),
});
export const importMedicinesSchema = z.object({
  rows: z
    .array(
      createMedicineSchema
        .omit({ taxCodeId: true, reference: true })
        .extend({ taxCode: entityCodeSchema.optional() }),
    )
    .min(1)
    .max(IMPORT_MAX_ROWS),
});
export const importTariffsSchema = z.object({
  rows: z
    .array(
      z.object({
        serviceCode: entityCodeSchema,
        scopeType: tariffScopeTypeSchema,
        /** Hospital or branch code; omitted for organization scope. */
        scopeCode: entityCodeSchema.optional(),
        patientCategoryCode: entityCodeSchema.optional(),
        amountMinor: z.number().int().min(0).max(100_000_000_00),
        effectiveFrom: z.iso.datetime().optional(),
      }),
    )
    .min(1)
    .max(IMPORT_MAX_ROWS),
});
export const importResultSchema = z.object({ created: z.number().int() });
