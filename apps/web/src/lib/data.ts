import type { Branch, Department, Hospital, Member, Role } from '@hms/contracts';
import { useApi } from '@hms/ui';
import { useQuery } from '@tanstack/react-query';

export interface Page<T> {
  data: T[];
  page: { nextCursor: string | null; limit: number };
}

export function useHospitals() {
  const api = useApi();
  return useQuery({
    queryKey: ['hospitals'],
    queryFn: () => api.get<Page<Hospital>>('/api/v1/hospitals', { limit: 200 }),
  });
}

export function useBranches(hospitalId?: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['branches', hospitalId ?? 'all'],
    queryFn: () => api.get<Page<Branch>>('/api/v1/branches', { limit: 200, hospitalId }),
  });
}

export function useDepartments(branchId?: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['departments', branchId ?? 'all'],
    queryFn: () => api.get<Page<Department>>('/api/v1/departments', { limit: 200, branchId }),
  });
}

export function useRoles(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['roles'],
    queryFn: () => api.get<{ data: Role[] }>('/api/v1/roles'),
    enabled,
  });
}

export function useMembers(query: { search?: string; status?: string }) {
  const api = useApi();
  return useQuery({
    queryKey: ['users', query],
    queryFn: () => api.get<Page<Member>>('/api/v1/users', { limit: 200, ...query }),
  });
}

export const scopeLabel: Record<string, string> = {
  organization: 'Whole organization',
  hospital: 'Hospital',
  branch: 'Branch',
  department: 'Department',
};

export interface MasterOption {
  id: string;
  code?: string;
  name?: string;
  display?: string;
  genericName?: string;
  isActive: boolean;
}

/** Active and inactive entries of an organization master (inactive ones still label old records). */
export function useMasterOptions(resource: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['masters', resource, 'options'],
    queryFn: () => api.get<Page<MasterOption>>(`/api/v1/masters/${resource}`, { limit: 500 }),
    enabled,
    staleTime: 30_000,
  });
}

export const optionLabel = (o: MasterOption) =>
  o.name ? (o.code ? `${o.name} (${o.code})` : o.name) : (o.display ?? o.genericName ?? o.id);
