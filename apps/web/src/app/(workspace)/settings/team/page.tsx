'use client';

import type { PendingInvite, Role, TeamMember } from '@clientflow/shared';
import { useQuery } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CopyField } from '@/components/common/timeline';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Modal } from '@/components/ui/dialog';
import { Field, FormError, Input, Select } from '@/components/ui/field';
import { PageHeader, Panel, useTitle } from '@/components/ui/page';
import { ErrorState, ReadOnlyNote, SkeletonTable } from '@/components/ui/states';
import { api } from '@/lib/api';
import { K, useApiMutation } from '@/lib/mutations';
import { useSession } from '@/lib/session';

const ROLE_LABELS: Record<Role, string> = { owner: 'Owner', staff: 'Staff', readonly: 'Read-only' };
const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including settings, team, prices and the demo clock.',
  staff: 'Day-to-day work: enquiries, quotes, bookings, invoices and payments.',
  readonly: 'Can view everything and export, but cannot change anything.',
};

function InviteModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('staff');
  const [link, setLink] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setEmail('');
      setRole('staff');
      setLink(null);
    }
  }, [open]);
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const invite = useApiMutation(
    () =>
      api<{ inviteId: string; link: string }>('/settings/team/invites', {
        method: 'POST',
        body: { email: email.trim(), role },
      }),
    {
      invalidate: [K.settings('team')],
      errorTitle: false,
      onSuccess: (r) => setLink(r.link),
    },
  );
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={link ? 'Invitation created' : 'Invite a teammate'}
      onSubmit={link ? undefined : () => valid && invite.mutate()}
      footer={
        link ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" busy={invite.isPending} disabled={!valid}>
              Create invitation
            </Button>
          </>
        )
      }
    >
      {link ? (
        <div className="stack">
          <p className="small">
            The invitation email to {email.trim()} is in the outbox. You can also share this link directly; it
            works once and expires in 7 days.
          </p>
          <CopyField value={link} label="Invitation link" />
        </div>
      ) : (
        <div className="stack">
          <Field label="Email">
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={254}
              autoComplete="off"
            />
          </Field>
          <Field label="Role" hint={ROLE_HELP[role]}>
            <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </Select>
          </Field>
          <FormError error={invite.error} />
        </div>
      )}
    </Modal>
  );
}

export default function TeamPage() {
  useTitle('Team');
  const { f, isOwner } = useSession();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [revoking, setRevoking] = useState<PendingInvite | null>(null);
  const team = useQuery({
    queryKey: K.settings('team'),
    queryFn: () => api<{ members: TeamMember[]; invites: PendingInvite[] }>('/settings/team'),
  });
  const changeRole = useApiMutation(
    ({ id, role }: { id: string; role: Role }) =>
      api(`/settings/team/members/${id}`, { method: 'PATCH', body: { role } }),
    {
      invalidate: [K.settings('team')],
      success: 'Role updated',
      errorTitle: 'Role not changed',
    },
  );
  const remove = useApiMutation((id: string) => api(`/settings/team/members/${id}`, { method: 'DELETE' }), {
    invalidate: [K.settings('team')],
    success: 'Removed from the studio',
    errorTitle: false,
    onSuccess: () => setRemoving(null),
  });
  const revoke = useApiMutation((id: string) => api(`/settings/team/invites/${id}`, { method: 'DELETE' }), {
    invalidate: [K.settings('team')],
    success: 'Invitation revoked',
    errorTitle: false,
    onSuccess: () => setRevoking(null),
  });
  return (
    <div className="stack-l">
      <PageHeader
        title="Team"
        meta="Who can sign in to this studio, and what they can do."
        actions={
          isOwner ? (
            <Button variant="primary" icon={<UserPlus />} onClick={() => setInviteOpen(true)}>
              Invite
            </Button>
          ) : (
            <ReadOnlyNote>Only owners manage the team</ReadOnlyNote>
          )
        }
      />
      {team.isPending ? (
        <SkeletonTable columns={3} rows={3} />
      ) : team.error ? (
        <ErrorState error={team.error} onRetry={() => void team.refetch()} />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Member</th>
                  <th scope="col">Role</th>
                  <th scope="col" className="hide-sm">
                    Joined
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {team.data.members.map((m) => (
                  <tr key={m.membershipId}>
                    <td>
                      <span className="primary-cell">
                        {m.name}
                        {m.isYou ? <span className="muted"> (you)</span> : null}
                      </span>
                      <span className="sub">{m.email}</span>
                    </td>
                    <td>
                      {isOwner && !m.isYou ? (
                        <Select
                          value={m.role}
                          onChange={(e) =>
                            changeRole.mutate({ id: m.membershipId, role: e.target.value as Role })
                          }
                          aria-label={`Role for ${m.name}`}
                          style={{ width: 140 }}
                          disabled={changeRole.isPending}
                        >
                          {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        ROLE_LABELS[m.role]
                      )}
                    </td>
                    <td className="hide-sm">{f.shortDate(m.joinedAt)}</td>
                    <td className="num">
                      {isOwner && !m.isYou ? (
                        <Button size="small" variant="ghost" onClick={() => setRemoving(m)}>
                          Remove
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Panel title="Pending invitations" flush>
            {team.data.invites.length ? (
              <ul className="list-rows small">
                {team.data.invites.map((i) => (
                  <li key={i.id} className="spread">
                    <span>
                      {i.email}{' '}
                      <span className="muted">
                        · {ROLE_LABELS[i.role]} · expires {f.relativeDay(i.expiresAt).toLowerCase()}
                      </span>
                    </span>
                    {isOwner ? (
                      <Button size="small" variant="ghost" onClick={() => setRevoking(i)}>
                        Revoke
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-inline">No pending invitations.</p>
            )}
          </Panel>
          <Panel title="What each role can do">
            <dl className="dl small">
              {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                <div key={r} style={{ display: 'contents' }}>
                  <dt>{ROLE_LABELS[r]}</dt>
                  <dd>{ROLE_HELP[r]}</dd>
                </div>
              ))}
            </dl>
          </Panel>
        </>
      )}
      <InviteModal open={inviteOpen} onClose={() => setInviteOpen(false)} />
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? 'this member'}?`}
        body="They lose access to this studio straight away. Their past activity stays in the history and audit log."
        confirmLabel="Remove member"
        danger
        busy={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (removing) remove.mutate(removing.membershipId);
        }}
      />
      <ConfirmDialog
        open={Boolean(revoking)}
        onClose={() => setRevoking(null)}
        title="Revoke this invitation?"
        body={`The link sent to ${revoking?.email ?? ''} stops working. You can invite them again later.`}
        confirmLabel="Revoke invitation"
        danger
        busy={revoke.isPending}
        error={revoke.error}
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking.id);
        }}
      />
    </div>
  );
}
