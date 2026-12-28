'use client';

import type { ClientDetail, ClientSummary } from '@clientflow/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/dialog';
import { Field, FormError, Input, Textarea } from '@/components/ui/field';
import { api, isApiError } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Create a client, or edit one when `client` is given. */
export function ClientDrawer({
  open,
  onClose,
  client,
}: {
  open: boolean;
  onClose: () => void;
  client?: ClientDetail;
}) {
  const router = useRouter();
  const blank = { name: '', email: '', phone: '', company: '', notes: '' };
  const [d, setD] = useState(blank);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (open) {
      setTouched(false);
      setD(
        client
          ? {
              name: client.name,
              email: client.email ?? '',
              phone: client.phone ?? '',
              company: client.company ?? '',
              notes: client.notes ?? '',
            }
          : blank,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client]);
  const body = {
    name: d.name.trim(),
    email: d.email.trim() || null,
    phone: d.phone.trim() || null,
    company: d.company.trim() || null,
    notes: d.notes.trim() || null,
  };
  const save = useApiMutation(
    () =>
      client
        ? api<ClientDetail>(`/clients/${client.id}`, { method: 'PATCH', body })
        : api<ClientSummary>('/clients', { method: 'POST', body }),
    {
      invalidate: [K.clients, ...(client ? [K.client(client.id)] : [])],
      success: client ? 'Client updated' : 'Client added',
      errorTitle: false,
      onSuccess: (c) => {
        onClose();
        if (!client) router.push(`/clients/${c.id}`);
      },
    },
  );
  const fe = isApiError(save.error) ? save.error.fieldErrors : {};
  const errors = {
    name: touched && !d.name.trim() ? 'A name is required.' : fe.name,
    email: touched && d.email.trim() && !EMAIL.test(d.email.trim()) ? 'Check the email address.' : fe.email,
  };
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={client ? 'Edit client' : 'New client'}
      onSubmit={() => {
        setTouched(true);
        if (d.name.trim() && (!d.email.trim() || EMAIL.test(d.email.trim()))) save.mutate();
      }}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={save.isPending}>
            {client ? 'Save changes' : 'Add client'}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field
          label="Name"
          className="span-2"
          error={errors.name}
          hint="A person, a couple (“Priya & Sam”) or a business."
        >
          <Input
            value={d.name}
            onChange={(e) => setD({ ...d, name: e.target.value })}
            maxLength={160}
            autoComplete="off"
          />
        </Field>
        <Field label="Email" optional error={errors.email}>
          <Input
            type="email"
            value={d.email}
            onChange={(e) => setD({ ...d, email: e.target.value })}
            maxLength={254}
            autoComplete="off"
          />
        </Field>
        <Field label="Phone" optional>
          <Input
            type="tel"
            value={d.phone}
            onChange={(e) => setD({ ...d, phone: e.target.value })}
            maxLength={40}
            autoComplete="off"
          />
        </Field>
        <Field label="Company" optional className="span-2">
          <Input
            value={d.company}
            onChange={(e) => setD({ ...d, company: e.target.value })}
            maxLength={160}
          />
        </Field>
        <Field label="Notes" optional className="span-2" hint="Only your team sees these.">
          <Textarea
            rows={4}
            value={d.notes}
            onChange={(e) => setD({ ...d, notes: e.target.value })}
            maxLength={4000}
          />
        </Field>
        <div className="span-2">
          <FormError error={save.error} />
        </div>
      </div>
    </Drawer>
  );
}
