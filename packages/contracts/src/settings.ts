import { z } from 'zod';

export const settingScopeTypeSchema = z.enum(['organization', 'hospital', 'branch']);
export type SettingScopeType = z.infer<typeof settingScopeTypeSchema>;

const isValidTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export interface SettingDefinition<T extends z.ZodType = z.ZodType> {
  key: string;
  description: string;
  scopes: readonly SettingScopeType[];
  schema: T;
  defaultValue: z.infer<T>;
}

const define = <T extends z.ZodType>(d: SettingDefinition<T>): SettingDefinition<T> => d;

/**
 * Registry of tenant settings. Adding a key here is the only way to introduce a new setting.
 * Defaults are platform defaults; tenants override them per scope.
 */
export const SETTING_DEFINITIONS = [
  define({
    key: 'general.timeZone',
    description: 'IANA time zone used to display times.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.string().refine(isValidTimeZone, 'Unknown time zone.'),
    defaultValue: 'Asia/Kolkata',
  }),
  define({
    key: 'general.locale',
    description: 'Default language and region for the user interface and printouts.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['en-IN']),
    defaultValue: 'en-IN',
  }),
  define({
    key: 'general.dateFormat',
    description: 'Date display format.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['DD/MM/YYYY', 'DD-MM-YYYY', 'YYYY-MM-DD']),
    defaultValue: 'DD/MM/YYYY',
  }),
  define({
    key: 'general.currency',
    description: 'ISO 4217 currency for all amounts of the organization.',
    scopes: ['organization'],
    schema: z.enum(['INR']),
    defaultValue: 'INR',
  }),
  define({
    key: 'finance.financialYearStartMonth',
    description: 'Month (1–12) in which the financial year starts; used for numbering and reports.',
    scopes: ['organization', 'hospital'],
    schema: z.number().int().min(1).max(12),
    defaultValue: 4,
  }),
  define({
    key: 'patients.historyVisibility',
    description:
      'organization: clinical users see a patient’s history from all hospitals; hospital: other hospitals’ history only through explicit sharing (ADR-0012).',
    scopes: ['organization'],
    schema: z.enum(['organization', 'hospital']),
    defaultValue: 'organization',
  }),
  define({
    key: 'security.mfaRequired',
    description: 'Require an authenticator app (MFA) for every user of the organization (AR-06).',
    scopes: ['organization'],
    schema: z.boolean(),
    defaultValue: false,
  }),
] as const;

export type SettingKey = (typeof SETTING_DEFINITIONS)[number]['key'];

export const settingDefinitionByKey: ReadonlyMap<string, SettingDefinition> = new Map(
  SETTING_DEFINITIONS.map((d) => [d.key, d as SettingDefinition]),
);

export const settingsQuerySchema = z.object({
  scopeType: settingScopeTypeSchema.default('organization'),
  scopeId: z.uuid().optional(),
});

export const putSettingSchema = z.object({
  scopeType: settingScopeTypeSchema,
  scopeId: z.uuid().optional(),
  value: z.unknown(),
});
export type PutSettingInput = z.infer<typeof putSettingSchema>;

export const effectiveSettingSchema = z.object({
  key: z.string(),
  value: z.unknown(),
  source: z.enum(['default', 'organization', 'hospital', 'branch']),
  sourceScopeId: z.string().nullable(),
  overrideVersion: z.number().int().nullable(),
});
export const effectiveSettingsSchema = z.object({
  scopeType: settingScopeTypeSchema,
  scopeId: z.string(),
  data: z.array(effectiveSettingSchema),
});
