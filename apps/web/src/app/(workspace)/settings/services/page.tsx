'use client';

import { formatQuantity, parseQuantity, type ServiceItem } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { Package, Pencil, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, MoneyInput, Select, Textarea } from '@/components/ui/field';
import { PageHeader, useTitle } from '@/components/ui/page';
import { EmptyState, ErrorState, ReadOnlyNote, SkeletonTable } from '@/components/ui/states';
import { api } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

type Draft = {
  name: string;
  description: string;
  kind: 'service' | 'package';
  unitLabel: string;
  price: number | null;
  qty: string;
  taxable: boolean;
  duration: string;
  inclusions: string;
  active: boolean;
};

const blank: Draft = {
  name: '',
  description: '',
  kind: 'service',
  unitLabel: 'hour',
  price: null,
  qty: '1',
  taxable: true,
  duration: '',
  inclusions: '',
  active: true,
};

function ServiceModal({
  service,
  open,
  onClose,
}: {
  service: ServiceItem | null;
  open: boolean;
  onClose: () => void;
}) {
  const { org, f } = useSession();
  const [d, setD] = useState<Draft>(blank);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!open) return;
    setTouched(false);
    setD(
      service
        ? {
            name: service.name,
            description: service.description ?? '',
            kind: service.kind,
            unitLabel: service.unitLabel,
            price: service.unitPriceMinor,
            qty: formatQuantity(service.defaultQuantityX100),
            taxable: service.taxable,
            duration: service.durationMinutes ? String(service.durationMinutes / 60) : '',
            inclusions: service.inclusions.join('\n'),
            active: service.active,
          }
        : blank,
    );
  }, [open, service]);
  const qty = parseQuantity(d.qty);
  const hours = d.duration.trim() === '' ? null : Number(d.duration);
  const durationOk =
    hours === null ||
    (Number.isFinite(hours) && hours * 60 >= 15 && hours * 60 <= 1440 && Number.isInteger(hours * 4));
  const errors = {
    name: touched && !d.name.trim() ? 'A name is required.' : null,
    unitLabel: touched && !d.unitLabel.trim() ? 'For example hour, package or print.' : null,
    price: touched && d.price === null ? 'Enter a price (0 is allowed).' : null,
    qty: qty === null || qty < 1 ? 'A quantity above zero, up to two decimals.' : null,
    duration: durationOk ? null : 'Between 0.25 and 24 hours, in quarter hours.',
  };
  const ok =
    d.name.trim() && d.unitLabel.trim() && d.price !== null && qty !== null && qty >= 1 && durationOk;
  const save = useApiMutation(
    () =>
      api(service ? `/settings/services/${service.id}` : '/settings/services', {
        method: service ? 'PUT' : 'POST',
        body: {
          name: d.name.trim(),
          description: d.description.trim() || undefined,
          kind: d.kind,
          unitLabel: d.unitLabel.trim(),
          unitPriceMinor: d.price,
          defaultQuantityX100: qty,
          taxable: d.taxable,
          inclusions: d.inclusions
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean),
          durationMinutes: hours === null ? null : Math.round(hours * 60),
          active: d.active,
        },
      }),
    {
      invalidate: [K.settings('services'), K.settings('services-all')],
      success: service ? 'Service saved' : 'Service added',
      errorTitle: false,
      onSuccess: onClose,
    },
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={service ? `Edit ${service.name}` : 'New service or package'}
      subtitle="Changes apply to new quotes. Quotes already created keep their own copy of each line."
      onSubmit={() => {
        setTouched(true);
        if (ok) save.mutate();
      }}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Name" error={errors.name}>
          <Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={120} />
        </Field>
        <Field label="Type">
          <Select value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value as Draft['kind'] })}>
            <option value="service">Service (priced per unit)</option>
            <option value="package">Package (bundle with inclusions)</option>
          </Select>
        </Field>
        <Field label="Description" optional className="span-2" hint="Appears under the line on the proposal.">
          <Textarea
            rows={2}
            value={d.description}
            onChange={(e) => setD({ ...d, description: e.target.value })}
            maxLength={1000}
          />
        </Field>
        <Field
          label={`Price (${org.currency})`}
          error={errors.price}
          hint={`Per ${d.unitLabel || 'unit'}, ${org.taxMode === 'inclusive' ? `including ${org.taxLabel}` : `before ${org.taxLabel}`}.`}
        >
          <MoneyInput value={d.price} onChange={(v) => setD({ ...d, price: v })} currency={org.currency} />
        </Field>
        <Field label="Unit" error={errors.unitLabel}>
          <Input
            value={d.unitLabel}
            onChange={(e) => setD({ ...d, unitLabel: e.target.value })}
            maxLength={20}
            placeholder="hour"
          />
        </Field>
        <Field label="Default quantity" error={errors.qty}>
          <Input value={d.qty} onChange={(e) => setD({ ...d, qty: e.target.value })} inputMode="decimal" />
        </Field>
        <Field
          label="Typical duration (hours)"
          optional
          error={errors.duration}
          hint="Used to suggest a booking length."
        >
          <Input
            value={d.duration}
            onChange={(e) => setD({ ...d, duration: e.target.value })}
            inputMode="decimal"
          />
        </Field>
        {d.kind === 'package' ? (
          <Field label="Inclusions" optional className="span-2" hint="One per line, listed on the proposal.">
            <Textarea
              rows={4}
              value={d.inclusions}
              onChange={(e) => setD({ ...d, inclusions: e.target.value })}
            />
          </Field>
        ) : null}
        <div className="span-2 row-wrap" style={{ gap: 24 }}>
          <Checkbox
            label={`Charge ${org.taxLabel}`}
            checked={d.taxable}
            onChange={(e) => setD({ ...d, taxable: e.target.checked })}
          />
          <Checkbox
            label="Available on new quotes"
            checked={d.active}
            onChange={(e) => setD({ ...d, active: e.target.checked })}
          />
        </div>
        {d.price !== null && qty ? (
          <p className="span-2 small muted">
            A default line comes to {f.money(Math.round((d.price * qty) / 100))} before discounts.
          </p>
        ) : null}
        <div className="span-2">
          <FormError error={save.error} />
        </div>
      </div>
    </Modal>
  );
}

export default function ServicesPage() {
  useTitle('Services and packages');
  const { f, isOwner } = useSession();
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<ServiceItem | null | 'new'>(null);
  const list = useQuery({
    queryKey: K.settings(showInactive ? 'services-all' : 'services'),
    queryFn: () => api<ServiceItem[]>(`/settings/services${showInactive ? '?includeInactive=true' : ''}`),
  });
  return (
    <div>
      <PageHeader
        title="Services and packages"
        meta="Your price list. Add any of these to a quote in one step."
        actions={
          isOwner ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
              New service
            </Button>
          ) : (
            <ReadOnlyNote>Only owners can edit the price list</ReadOnlyNote>
          )
        }
      />
      <div className="toolbar">
        <Checkbox
          label="Show retired services"
          checked={showInactive}
          onChange={(e) => setShowInactive(e.target.checked)}
        />
      </div>
      {list.isPending ? (
        <SkeletonTable columns={4} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<Package />}
            title="No services yet"
            actions={
              isOwner ? (
                <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
                  Add your first service
                </Button>
              ) : undefined
            }
          >
            Add the packages and hourly services you quote most often.
          </EmptyState>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Service</th>
                <th scope="col" className="hide-sm">
                  Unit
                </th>
                <th scope="col" className="num">
                  Price
                </th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.id} style={s.active ? undefined : { opacity: 0.65 }}>
                  <td>
                    <span className="primary-cell">{s.name}</span>
                    <span className="sub">
                      {s.kind === 'package'
                        ? `Package${s.inclusions.length ? ` · ${s.inclusions.length} inclusions` : ''}`
                        : 'Service'}
                      {s.durationMinutes ? ` · ${s.durationMinutes / 60} h` : ''}
                      {s.taxable ? '' : ' · no tax'}
                      {s.active ? '' : ' · retired'}
                    </span>
                  </td>
                  <td className="hide-sm">
                    {formatQuantity(s.defaultQuantityX100)} × {s.unitLabel}
                  </td>
                  <td className="num">{f.money(s.unitPriceMinor)}</td>
                  <td className="num">
                    {isOwner ? (
                      <Button
                        size="small"
                        variant="ghost"
                        icon={<Pencil />}
                        label={`Edit ${s.name}`}
                        onClick={() => setEditing(s)}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ServiceModal
        service={editing === 'new' ? null : editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}
