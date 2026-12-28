'use client';

import type { EnquiryListItem } from '@clientflow/shared';
import { Check, Clock, Ellipsis, Mail } from 'lucide-react';
import { DateTime } from 'luxon';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { Field, FormError, Input, Textarea } from '@/components/ui/field';
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { api } from '@/lib/api';
import { fromLocalInput, toLocalInput } from '@/lib/format';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

const keys = (id: string) => [K.enquiries, K.enquiry(id), K.today, K.outbox];

/** Done / snooze / email controls for a follow-up. */
export function FollowUpActions({
  enquiry,
  compact,
}: {
  enquiry: Pick<EnquiryListItem, 'id' | 'title' | 'nextFollowUpAt' | 'nextStep' | 'client'>;
  compact?: boolean;
}) {
  const { org, now, canWrite } = useSession();
  const [doneOpen, setDoneOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [note, setNote] = useState('');
  const [at, setAt] = useState('');
  const [nextStep, setNextStep] = useState('');

  const complete = useApiMutation(
    (n: string) =>
      api(`/enquiries/${enquiry.id}/follow-up/complete`, { method: 'POST', body: { note: n || undefined } }),
    {
      invalidate: keys(enquiry.id),
      success: 'Follow-up marked done',
      errorTitle: false,
      onSuccess: () => setDoneOpen(false),
    },
  );
  const schedule = useApiMutation(
    (v: { at: string; nextStep?: string }) =>
      api(`/enquiries/${enquiry.id}/follow-up`, { method: 'POST', body: v }),
    {
      invalidate: keys(enquiry.id),
      success: (_r, v) =>
        `Follow-up set for ${DateTime.fromISO(v.at).setZone(org.timezone).toFormat('ccc d LLL, h:mm a')}`,
      errorTitle: 'Could not reschedule',
      onSuccess: () => setScheduleOpen(false),
    },
  );
  const email = useApiMutation(() => api(`/enquiries/${enquiry.id}/follow-up/email`, { method: 'POST' }), {
    invalidate: keys(enquiry.id),
    success: `Follow-up email added to the outbox for ${enquiry.client.name}`,
    errorTitle: 'Could not queue the email',
  });

  if (!canWrite) return null;
  const snooze = (days: number) => {
    const target = DateTime.fromJSDate(now())
      .setZone(org.timezone)
      .plus({ days })
      .set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
    schedule.mutate({ at: target.toUTC().toISO()! });
  };

  return (
    <>
      <div className="row" style={{ gap: 4 }}>
        {enquiry.nextFollowUpAt ? (
          <Button size="small" icon={<Check />} onClick={() => setDoneOpen(true)}>
            {compact ? null : 'Done'}
          </Button>
        ) : null}
        <Menu
          trigger={(p) => (
            <Button
              size="small"
              variant="ghost"
              icon={<Ellipsis />}
              label={`More follow-up actions for ${enquiry.title}`}
              {...p}
            />
          )}
        >
          {(close) => (
            <>
              <div className="menu-label">Snooze to 9:00 am</div>
              <MenuItem icon={<Clock />} onSelect={() => (close(), snooze(1))}>
                Tomorrow
              </MenuItem>
              <MenuItem icon={<Clock />} onSelect={() => (close(), snooze(3))}>
                In 3 days
              </MenuItem>
              <MenuItem icon={<Clock />} onSelect={() => (close(), snooze(7))}>
                Next week
              </MenuItem>
              <MenuItem
                icon={<Clock />}
                onSelect={() => {
                  close();
                  setAt(toLocalInput(enquiry.nextFollowUpAt ?? now(), org.timezone));
                  setNextStep(enquiry.nextStep ?? '');
                  setScheduleOpen(true);
                }}
              >
                Pick a time…
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={<Mail />} disabled={email.isPending} onSelect={() => (close(), email.mutate())}>
                Send follow-up email
              </MenuItem>
            </>
          )}
        </Menu>
      </div>

      <Modal
        open={doneOpen}
        onClose={() => setDoneOpen(false)}
        title="Mark follow-up done"
        subtitle={enquiry.title}
        onSubmit={() => complete.mutate(note.trim())}
        footer={
          <>
            <Button onClick={() => setDoneOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" busy={complete.isPending}>
              Mark done
            </Button>
          </>
        }
      >
        <div className="stack">
          <Field label="What happened?" optional hint="Saved as a note on the enquiry's timeline.">
            <Textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              autoFocus
              placeholder="Called Sophie; she is checking dates with Daniel."
            />
          </Field>
          <FormError error={complete.error} />
        </div>
      </Modal>

      <Modal
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        title="Schedule follow-up"
        subtitle={enquiry.title}
        onSubmit={() => {
          const iso = fromLocalInput(at, org.timezone);
          if (iso) schedule.mutate({ at: iso, nextStep: nextStep.trim() || undefined });
        }}
        footer={
          <>
            <Button onClick={() => setScheduleOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" busy={schedule.isPending} disabled={!at}>
              Save
            </Button>
          </>
        }
      >
        <div className="stack">
          <Field label="When" hint={`In ${org.timezone.replace(/_/g, ' ')}`}>
            <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
          </Field>
          <Field label="Next step" optional>
            <Input value={nextStep} onChange={(e) => setNextStep(e.target.value)} maxLength={200} />
          </Field>
        </div>
      </Modal>
    </>
  );
}
