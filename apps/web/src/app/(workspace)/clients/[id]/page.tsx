'use client';

import type { ClientDetail, Contact } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Ellipsis, Mail, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ClientDrawer } from '@/components/clients/client-form';
import { NewEnquiryDrawer } from '@/components/enquiries/new-enquiry';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Select } from '@/components/ui/field';
import { Menu, MenuItem } from '@/components/ui/menu';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonPanel } from '@/components/ui/states';
import { InvoicePill, StagePill } from '@/components/ui/status';
import { api } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

const ROLES: Record<string, string> = {
  primary: 'Primary',
  partner: 'Partner',
  planner: 'Planner',
  assistant: 'Assistant',
  billing: 'Billing',
  other: 'Other',
};

function ContactModal({
  clientId,
  contact,
  open,
  onClose,
}: {
  clientId: string;
  contact: Contact | null;
  open: boolean;
  onClose: () => void;
}) {
  const [d, setD] = useState({ name: '', email: '', phone: '', role: 'partner', isPrimary: false });
  useEffect(() => {
    if (open)
      setD(
        contact
          ? {
              name: contact.name,
              email: contact.email ?? '',
              phone: contact.phone ?? '',
              role: contact.role,
              isPrimary: contact.isPrimary,
            }
          : { name: '', email: '', phone: '', role: 'partner', isPrimary: false },
      );
  }, [open, contact]);
  const body = {
    name: d.name.trim(),
    email: d.email.trim() || null,
    phone: d.phone.trim() || null,
    role: d.role,
    isPrimary: d.isPrimary,
  };
  const save = useApiMutation(
    () =>
      api(contact ? `/clients/${clientId}/contacts/${contact.id}` : `/clients/${clientId}/contacts`, {
        method: contact ? 'PUT' : 'POST',
        body,
      }),
    {
      invalidate: [K.client(clientId)],
      success: contact ? 'Contact updated' : 'Contact added',
      errorTitle: false,
      onSuccess: onClose,
    },
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={contact ? 'Edit contact' : 'Add a contact'}
      subtitle="Partners, planners or whoever pays: people you deal with for this client."
      onSubmit={() => d.name.trim() && save.mutate()}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={save.isPending} disabled={!d.name.trim()}>
            Save contact
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Name">
          <Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={160} />
        </Field>
        <Field label="Role">
          <Select value={d.role} onChange={(e) => setD({ ...d, role: e.target.value })}>
            {Object.entries(ROLES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Email" optional>
          <Input
            type="email"
            value={d.email}
            onChange={(e) => setD({ ...d, email: e.target.value })}
            maxLength={254}
          />
        </Field>
        <Field label="Phone" optional>
          <Input
            type="tel"
            value={d.phone}
            onChange={(e) => setD({ ...d, phone: e.target.value })}
            maxLength={40}
          />
        </Field>
        <div className="span-2">
          <Checkbox
            label="Primary contact"
            hint="Emails go to the client’s own address; this marks who you mainly talk to."
            checked={d.isPrimary}
            onChange={(e) => setD({ ...d, isPrimary: e.target.checked })}
          />
        </div>
        <div className="span-2">
          <FormError error={save.error} />
        </div>
      </div>
    </Modal>
  );
}

export default function ClientPage() {
  const { id } = useParams<{ id: string }>();
  const { f, canWrite } = useSession();
  const [editOpen, setEditOpen] = useState(false);
  const [enquiryOpen, setEnquiryOpen] = useState(false);
  const [contact, setContact] = useState<Contact | null | 'new'>(null);
  const [removing, setRemoving] = useState<Contact | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const query = useQuery({ queryKey: K.client(id), queryFn: () => api<ClientDetail>(`/clients/${id}`) });
  const c = query.data;
  useTitle(c?.name);
  const preset = useMemo(() => (c ? { id: c.id, name: c.name } : undefined), [c?.id, c?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const archive = useApiMutation(
    (archived: boolean) => api(`/clients/${id}`, { method: 'PATCH', body: { archived } }),
    {
      invalidate: [K.client(id), K.clients],
      success: (_r, archived) => (archived ? 'Client archived' : 'Client restored'),
      errorTitle: false,
      onSuccess: () => setArchiveOpen(false),
    },
  );
  const removeContact = useApiMutation(
    (cid: string) => api(`/clients/${id}/contacts/${cid}`, { method: 'DELETE' }),
    {
      invalidate: [K.client(id)],
      success: 'Contact removed',
      errorTitle: false,
      onSuccess: () => setRemoving(null),
    },
  );

  if (query.isPending) {
    return (
      <div className="content">
        <div className="columns">
          <SkeletonPanel lines={6} />
          <SkeletonPanel lines={4} />
        </div>
      </div>
    );
  }
  if (query.error || !c)
    return (
      <div className="content">
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  const outstanding = c.invoices.reduce((s, i) => s + (i.status === 'issued' ? i.outstandingMinor : 0), 0);

  return (
    <div className="content">
      <PageHeader
        crumbs={[{ href: '/clients', label: 'Clients' }]}
        title={c.name}
        status={
          c.archivedAt ? (
            <span className="pill" data-tone="stone">
              Archived
            </span>
          ) : undefined
        }
        meta={
          <span className="row-wrap" style={{ gap: '2px 12px' }}>
            {c.company ? <span>{c.company}</span> : null}
            <span>Client since {f.date(c.createdAt)}</span>
          </span>
        }
        actions={
          canWrite ? (
            <>
              <Menu trigger={(p) => <Button icon={<Ellipsis />} label="More actions" {...p} />}>
                {(close) => (
                  <>
                    <MenuItem icon={<Pencil />} onSelect={() => (close(), setEditOpen(true))}>
                      Edit details
                    </MenuItem>
                    {c.archivedAt ? (
                      <MenuItem icon={<ArchiveRestore />} onSelect={() => (close(), archive.mutate(false))}>
                        Restore client
                      </MenuItem>
                    ) : (
                      <MenuItem icon={<Archive />} danger onSelect={() => (close(), setArchiveOpen(true))}>
                        Archive client
                      </MenuItem>
                    )}
                  </>
                )}
              </Menu>
              {!c.archivedAt ? (
                <Button variant="primary" icon={<Plus />} onClick={() => setEnquiryOpen(true)}>
                  New enquiry
                </Button>
              ) : null}
            </>
          ) : (
            <ReadOnlyNote />
          )
        }
      />
      <div className="columns">
        <div className="stack-l">
          <Panel title="Enquiries" sub={c.openEnquiries ? `${c.openEnquiries} open` : undefined} flush>
            {c.enquiries.length ? (
              <table className="table compact">
                <tbody>
                  {c.enquiries.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link href={`/enquiries/${e.id}`} className="primary-cell">
                          {e.title}
                        </Link>
                        <span className="sub">{e.eventDate ? f.calendarDate(e.eventDate) : 'No date'}</span>
                      </td>
                      <td>
                        <StagePill stage={e.stage} />
                      </td>
                      <td className="num">
                        {e.valueMinor !== null ? f.money(e.valueMinor) : <span className="muted">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="empty-inline">No enquiries yet.</p>
            )}
          </Panel>
          <Panel
            title="Invoices"
            sub={
              outstanding
                ? `${f.money(outstanding)} outstanding`
                : c.invoices.length
                  ? 'Nothing outstanding'
                  : undefined
            }
            flush
          >
            {c.invoices.length ? (
              <table className="table compact">
                <tbody>
                  {c.invoices.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <Link href={`/invoices/${i.id}`} className="primary-cell mono">
                          {i.reference}
                        </Link>
                        <span className="sub">{i.title}</span>
                      </td>
                      <td>
                        <InvoicePill status={i.displayStatus} />
                      </td>
                      <td className="num">{f.money(i.totalMinor, i.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="empty-inline">No invoices yet.</p>
            )}
          </Panel>
        </div>
        <div className="stack-l">
          <Panel
            title="Details"
            actions={
              canWrite ? (
                <Button
                  size="small"
                  variant="ghost"
                  icon={<Pencil />}
                  label="Edit details"
                  onClick={() => setEditOpen(true)}
                />
              ) : null
            }
          >
            <div className="stack-s small">
              {c.email ? (
                <a href={`mailto:${c.email}`} className="row">
                  <Mail size={14} aria-hidden /> {c.email}
                </a>
              ) : (
                <span className="muted">
                  No email on file. Quotes and invoices cannot be emailed until one is added.
                </span>
              )}
              {c.phone ? (
                <a href={`tel:${c.phone.replace(/\s/g, '')}`} className="row">
                  <Phone size={14} aria-hidden /> {c.phone}
                </a>
              ) : null}
              <dl className="dl" style={{ marginTop: 8 }}>
                <dt>Billed</dt>
                <dd className="tnum">{f.money(c.billedMinor)}</dd>
                <dt>Paid</dt>
                <dd className="tnum">{f.money(c.paidMinor)}</dd>
              </dl>
              {c.notes ? (
                <p className="ink-2" style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>
                  {c.notes}
                </p>
              ) : null}
            </div>
          </Panel>
          <Panel
            title="Contacts"
            actions={
              canWrite ? (
                <Button size="small" icon={<Plus />} onClick={() => setContact('new')}>
                  Add
                </Button>
              ) : null
            }
            flush
          >
            {c.contacts.length ? (
              <ul className="list-rows small">
                {c.contacts.map((ct) => (
                  <li key={ct.id} className="spread" style={{ alignItems: 'flex-start' }}>
                    <span style={{ minWidth: 0 }}>
                      <span style={{ fontWeight: 500 }}>{ct.name}</span>
                      <span className="muted">
                        {' '}
                        · {ROLES[ct.role] ?? ct.role}
                        {ct.isPrimary && ct.role !== 'primary' ? ', primary contact' : ''}
                      </span>
                      {ct.email ? <span style={{ display: 'block' }}>{ct.email}</span> : null}
                      {ct.phone ? (
                        <span className="muted" style={{ display: 'block' }}>
                          {ct.phone}
                        </span>
                      ) : null}
                    </span>
                    {canWrite ? (
                      <span className="row" style={{ gap: 2 }}>
                        <Button
                          size="small"
                          variant="ghost"
                          icon={<Pencil />}
                          label={`Edit ${ct.name}`}
                          onClick={() => setContact(ct)}
                        />
                        <Button
                          size="small"
                          variant="ghost"
                          icon={<Trash2 />}
                          label={`Remove ${ct.name}`}
                          onClick={() => setRemoving(ct)}
                        />
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-inline">No extra contacts.</p>
            )}
          </Panel>
        </div>
      </div>
      <ClientDrawer open={editOpen} onClose={() => setEditOpen(false)} client={c} />
      <NewEnquiryDrawer open={enquiryOpen} onClose={() => setEnquiryOpen(false)} presetClient={preset} />
      <ContactModal
        clientId={c.id}
        contact={contact === 'new' ? null : contact}
        open={contact !== null}
        onClose={() => setContact(null)}
      />
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? 'contact'}?`}
        body="The contact is deleted from this client. Past emails and history are not affected."
        confirmLabel="Remove contact"
        danger
        busy={removeContact.isPending}
        error={removeContact.error}
        onConfirm={() => {
          if (removing) removeContact.mutate(removing.id);
        }}
      />
      <ConfirmDialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        title={`Archive ${c.name}?`}
        body="Archived clients are hidden from lists and pickers. Their enquiries, invoices and history are kept, and you can restore them at any time."
        confirmLabel="Archive client"
        danger
        busy={archive.isPending}
        error={archive.error}
        onConfirm={() => archive.mutate(true)}
      />
    </div>
  );
}
