import type { Address, Branch, BranchType, Hospital, Organization } from '@hms/contracts';
import type { BranchRow, HospitalRow, OrganizationRow } from './schema';

interface AddressColumns {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}

export function addressToColumns(a: Address | null | undefined): AddressColumns {
  return {
    addressLine1: a?.line1 ?? null,
    addressLine2: a?.line2 ?? null,
    city: a?.city ?? null,
    district: a?.district ?? null,
    state: a?.state ?? null,
    postalCode: a?.postalCode ?? null,
    country: a?.country ?? null,
  };
}

export function columnsToAddress(r: AddressColumns): Address | null {
  if (!r.addressLine1 || !r.city || !r.state || !r.postalCode || !r.country) return null;
  return {
    line1: r.addressLine1,
    ...(r.addressLine2 ? { line2: r.addressLine2 } : {}),
    city: r.city,
    ...(r.district ? { district: r.district } : {}),
    state: r.state,
    postalCode: r.postalCode,
    country: r.country,
  };
}

const stamps = (r: { createdAt: Date; updatedAt: Date; version: number }) => ({
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  version: r.version,
});

export const toOrganization = (r: OrganizationRow): Organization => ({
  id: r.id,
  legalName: r.legalName,
  displayName: r.displayName,
  contactEmail: r.contactEmail,
  contactPhone: r.contactPhone,
  website: r.website,
  address: columnsToAddress(r)!,
  ...stamps(r),
});

export const toHospital = (r: HospitalRow): Hospital => ({
  id: r.id,
  code: r.code,
  name: r.name,
  legalEntityName: r.legalEntityName,
  gstin: r.gstin,
  registrationNumber: r.registrationNumber,
  contactEmail: r.contactEmail,
  contactPhone: r.contactPhone,
  address: columnsToAddress(r),
  isDefault: r.isDefault,
  isActive: r.isActive,
  ...stamps(r),
});

export const toBranch = (r: BranchRow): Branch => ({
  id: r.id,
  hospitalId: r.hospitalId,
  code: r.code,
  name: r.name,
  type: r.type as BranchType,
  registrationNumber: r.registrationNumber,
  hfrId: r.hfrId,
  contactEmail: r.contactEmail,
  contactPhone: r.contactPhone,
  address: columnsToAddress(r),
  isDefault: r.isDefault,
  isActive: r.isActive,
  ...stamps(r),
});

export const toDepartment = (r: import('./schema').DepartmentRow): import('@hms/contracts').Department => ({
  id: r.id,
  branchId: r.branchId,
  code: r.code,
  name: r.name,
  kind: r.kind as import('@hms/contracts').Department['kind'],
  specialtyId: r.specialtyId,
  description: r.description,
  isActive: r.isActive,
  ...stamps(r),
});
