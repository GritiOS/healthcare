import { Organization, updateOrganizationSchema } from '@hms/contracts';
import {
  Alert,
  applyServerErrors,
  Button,
  Card,
  DescriptionList,
  Field,
  Input,
  Loading,
  PageHeader,
  useAccess,
  useApi,
  useAuth,
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { AddressFields, formatAddress } from './common';

export function OrganizationPage() {
  const api = useApi();
  const { me } = useAuth();
  const access = useAccess();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const org = useQuery({
    queryKey: ['organization'],
    queryFn: () => api.get<Organization>('/api/v1/organization'),
  });
  const form = useZodForm(updateOrganizationSchema);
  if (!org.data) return <Loading />;
  const o = org.data;
  const canEdit =
    !!me?.workplace?.tenantId && access.can('organization:edit', { organizationId: me.workplace.tenantId });
  return (
    <>
      <PageHeader
        title="Organization"
        description="Legal and contact details of your organization."
        actions={
          canEdit &&
          !editing && (
            <Button
              variant="secondary"
              onClick={() => {
                form.reset({
                  legalName: o.legalName,
                  displayName: o.displayName,
                  contactEmail: o.contactEmail,
                  contactPhone: o.contactPhone,
                  address: o.address,
                });
                setEditing(true);
              }}
            >
              Edit
            </Button>
          )
        }
      />
      {editing ? (
        <Card>
          <form
            className="grid gap-4"
            onSubmit={form.handleSubmit(async (v) => {
              setError('');
              try {
                await api.patch('/api/v1/organization', v, o.version);
                await qc.invalidateQueries({ queryKey: ['organization'] });
                setEditing(false);
              } catch (err) {
                setError(applyServerErrors(err, form as never));
              }
            })}
          >
            {error && <Alert>{error}</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Legal name" error={form.formState.errors.legalName?.message}>
                {(p) => <Input {...p} {...form.register('legalName')} />}
              </Field>
              <Field label="Display name" error={form.formState.errors.displayName?.message}>
                {(p) => <Input {...p} {...form.register('displayName')} />}
              </Field>
              <Field label="Contact email" error={form.formState.errors.contactEmail?.message}>
                {(p) => <Input {...p} {...form.register('contactEmail')} type="email" />}
              </Field>
              <Field
                label="Contact phone"
                hint="International format, e.g. +919800000000"
                error={form.formState.errors.contactPhone?.message}
              >
                {(p) => <Input {...p} {...form.register('contactPhone')} type="tel" />}
              </Field>
            </div>
            <AddressFields form={form as never} prefix="address" />
            <div className="flex gap-2">
              <Button type="submit" busy={form.formState.isSubmitting}>
                Save
              </Button>
              <Button variant="secondary" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      ) : (
        <Card>
          <DescriptionList
            items={[
              ['Legal name', o.legalName],
              ['Display name', o.displayName],
              ['Contact email', o.contactEmail],
              ['Contact phone', o.contactPhone],
              ['Website', o.website],
              ['Address', formatAddress(o.address)],
            ]}
          />
        </Card>
      )}
    </>
  );
}
