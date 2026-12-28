'use client';

import {
  ENQUIRY_SOURCES,
  ENQUIRY_SOURCE_LABELS,
  EVENT_TYPES,
  EVENT_TYPE_LABELS,
  type EnquiryDetail,
  type TeamMember,
} from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/dialog';
import { Field, FormError, Input, MoneyInput, Select, Textarea } from '@/components/ui/field';
import { api } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

export function EditEnquiryDrawer({
  enquiry,
  open,
  onClose,
}: {
  enquiry: EnquiryDetail;
  open: boolean;
  onClose: () => void;
}) {
  const { org } = useSession();
  const team = useQuery({
    queryKey: K.settings('team'),
    queryFn: () => api<{ members: TeamMember[] }>('/settings/team'),
    enabled: open,
  });
  const initial = () => ({
    title: enquiry.title,
    eventType: enquiry.eventType,
    eventDate: enquiry.eventDate ?? '',
    venue: enquiry.venue ?? '',
    guestCount: enquiry.guestCount === null ? '' : String(enquiry.guestCount),
    source: enquiry.source,
    estimatedValueMinor: enquiry.estimatedValueMinor,
    message: enquiry.message ?? '',
    ownerUserId: enquiry.owner?.id ?? '',
    nextStep: enquiry.nextStep ?? '',
  });
  const [d, setD] = useState(initial);
  useEffect(() => {
    if (open) setD(initial());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const set = (p: Partial<typeof d>) => setD((s) => ({ ...s, ...p }));
  const save = useApiMutation(
    () =>
      api(`/enquiries/${enquiry.id}`, {
        method: 'PATCH',
        body: {
          title: d.title.trim(),
          eventType: d.eventType,
          eventDate: d.eventDate || null,
          venue: d.venue.trim() || null,
          guestCount: d.guestCount ? Number(d.guestCount) : null,
          source: d.source,
          estimatedValueMinor: d.estimatedValueMinor,
          message: d.message.trim() || null,
          ownerUserId: d.ownerUserId || null,
          nextStep: d.nextStep.trim() || null,
        },
      }),
    {
      invalidate: [K.enquiry(enquiry.id), K.enquiries, K.today],
      success: 'Enquiry updated',
      errorTitle: false,
      onSuccess: onClose,
    },
  );
  const titleError = d.title.trim() ? null : 'A title is required.';
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Edit enquiry"
      subtitle={enquiry.client.name}
      onSubmit={() => {
        if (!titleError) save.mutate();
      }}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={save.isPending}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Title" className="span-2" error={titleError}>
          <Input value={d.title} onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <Field label="Type">
          <Select value={d.eventType} onChange={(e) => set({ eventType: e.target.value })}>
            {EVENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {EVENT_TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Event date" optional>
          <Input type="date" value={d.eventDate} onChange={(e) => set({ eventDate: e.target.value })} />
        </Field>
        <Field label="Venue" optional>
          <Input value={d.venue} onChange={(e) => set({ venue: e.target.value })} />
        </Field>
        <Field label="Guests" optional>
          <Input
            inputMode="numeric"
            value={d.guestCount}
            onChange={(e) => set({ guestCount: e.target.value.replace(/\D/g, '') })}
          />
        </Field>
        <Field label="Source">
          <Select value={d.source} onChange={(e) => set({ source: e.target.value })}>
            {ENQUIRY_SOURCES.map((s) => (
              <option key={s} value={s}>
                {ENQUIRY_SOURCE_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Owner">
          <Select value={d.ownerUserId} onChange={(e) => set({ ownerUserId: e.target.value })}>
            <option value="">Unassigned</option>
            {(
              team.data?.members ??
              (enquiry.owner ? [{ userId: enquiry.owner.id, name: enquiry.owner.name } as TeamMember] : [])
            ).map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`Estimated value (${org.currency})`} optional>
          <MoneyInput
            value={d.estimatedValueMinor}
            onChange={(v) => set({ estimatedValueMinor: v })}
            currency={org.currency}
          />
        </Field>
        <Field label="Next step" optional>
          <Input value={d.nextStep} onChange={(e) => set({ nextStep: e.target.value })} maxLength={200} />
        </Field>
        <Field label="Their message" optional className="span-2">
          <Textarea rows={5} value={d.message} onChange={(e) => set({ message: e.target.value })} />
        </Field>
        <div className="span-2">
          <FormError error={save.error} />
        </div>
      </div>
    </Drawer>
  );
}
