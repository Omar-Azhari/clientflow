import { Inject, Injectable } from '@nestjs/common';
import type { ClientDetail, ClientSummary, Contact, EnquiryListItem, Paginated } from '@clientflow/shared';
import { and, asc, eq, ilike, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { notFound } from '../common/errors';
import { likePattern, pageArgs } from '../common/validation';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { clients, contacts, invoices } from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { invoiceSummaries } from '../read/read-models';
import type { ClientInputDto, ClientListQueryDto, ContactDto, UpdateClientDto } from './crm.dto';

export type { ClientDetail };

const aggregates = {
  openEnquiries:
    sql<number>`(select count(*) from enquiries e where e.organization_id = "clients"."organization_id" and e.client_id = "clients"."id" and e.stage not in ('completed','lost'))`.mapWith(
      Number,
    ),
  billedMinor:
    sql<number>`coalesce((select sum(i.total_minor) from invoices i where i.organization_id = "clients"."organization_id" and i.client_id = "clients"."id" and i.status in ('issued','paid')), 0)`.mapWith(
      Number,
    ),
  paidMinor:
    sql<number>`coalesce((select sum(i.amount_paid_minor) from invoices i where i.organization_id = "clients"."organization_id" and i.client_id = "clients"."id" and i.status <> 'void'), 0)`.mapWith(
      Number,
    ),
};

@Injectable()
export class ClientsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async list(ctx: Ctx, q: ClientListQueryDto): Promise<Paginated<ClientSummary>> {
    const { limit, offset, page, pageSize } = pageArgs(q);
    const where: SQL[] = [eq(clients.organizationId, ctx.orgId)];
    if ((q.status ?? 'active') === 'active') where.push(isNull(clients.archivedAt));
    if (q.status === 'archived') where.push(isNotNull(clients.archivedAt));
    if (q.q?.trim()) {
      const p = likePattern(q.q.trim());
      where.push(
        or(
          ilike(clients.name, p),
          ilike(clients.email, p),
          ilike(clients.phone, p),
          ilike(clients.company, p),
        )!,
      );
    }
    const [rows, [total]] = await Promise.all([
      this.db
        .select({ client: clients, ...aggregates })
        .from(clients)
        .where(and(...where))
        .orderBy(asc(sql`lower(${clients.name})`))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(clients)
        .where(and(...where)),
    ]);
    return {
      data: rows.map((r) => this.toSummary(r.client, r)),
      page,
      pageSize,
      total: total?.n ?? 0,
    };
  }

  private toSummary(
    c: typeof clients.$inferSelect,
    agg: { openEnquiries: number; billedMinor: number; paidMinor: number },
  ): ClientSummary {
    return {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      company: c.company,
      archivedAt: c.archivedAt,
      createdAt: c.createdAt,
      openEnquiries: agg.openEnquiries,
      billedMinor: agg.billedMinor,
      paidMinor: agg.paidMinor,
    };
  }

  async create(ctx: Ctx, dto: ClientInputDto, tx: DbOrTx = this.db): Promise<typeof clients.$inferSelect> {
    const [row] = await tx
      .insert(clients)
      .values({
        organizationId: ctx.orgId,
        name: dto.name.trim(),
        email: dto.email?.trim().toLowerCase() || null,
        phone: dto.phone?.trim() || null,
        company: dto.company?.trim() || null,
        notes: dto.notes ?? null,
      })
      .returning();
    await this.audit.record(tx, {
      organizationId: ctx.orgId,
      actor: userActor(ctx),
      action: 'client.created',
      entityType: 'client',
      entityId: row!.id,
      summary: `Added client ${row!.name}`,
      requestId: ctx.requestId,
    });
    if (row!.email || row!.phone) {
      await tx.insert(contacts).values({
        organizationId: ctx.orgId,
        clientId: row!.id,
        name: row!.name,
        email: row!.email,
        phone: row!.phone,
        role: 'primary',
        isPrimary: true,
      });
    }
    return row!;
  }

  async findByEmail(tx: DbOrTx, orgId: string, email: string) {
    const [row] = await tx
      .select()
      .from(clients)
      .where(
        and(eq(clients.organizationId, orgId), sql`lower(${clients.email}) = ${email.trim().toLowerCase()}`),
      );
    return row ?? null;
  }

  async getRow(tx: DbOrTx, orgId: string, id: string) {
    const [row] = await tx
      .select()
      .from(clients)
      .where(and(eq(clients.organizationId, orgId), eq(clients.id, id)));
    if (!row) throw notFound('Client');
    return row;
  }

  async detail(
    ctx: Ctx,
    id: string,
    listEnquiries: (where: SQL[]) => Promise<EnquiryListItem[]>,
  ): Promise<ClientDetail> {
    const [row] = await this.db
      .select({ client: clients, ...aggregates })
      .from(clients)
      .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, id)));
    if (!row) throw notFound('Client');
    const now = await this.clock.refresh();
    const [contactRows, enquiryRows, invoiceRows] = await Promise.all([
      this.db
        .select()
        .from(contacts)
        .where(and(eq(contacts.organizationId, ctx.orgId), eq(contacts.clientId, id)))
        .orderBy(sql`${contacts.isPrimary} desc`, asc(contacts.createdAt)),
      listEnquiries([sql`e.client_id = ${id}`]),
      invoiceSummaries(this.db, ctx.orgId, now, [eq(invoices.clientId, id)]),
    ]);
    return {
      ...this.toSummary(row.client, row),
      notes: row.client.notes,
      contacts: contactRows.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        phone: c.phone,
        role: c.role,
        isPrimary: c.isPrimary,
      })),
      enquiries: enquiryRows,
      invoices: invoiceRows,
    };
  }

  async update(ctx: Ctx, id: string, dto: UpdateClientDto): Promise<void> {
    await this.db.transaction(async (tx) => {
      const before = await this.getRow(tx, ctx.orgId, id);
      const { archived, ...fields } = dto;
      const patch: Partial<typeof clients.$inferInsert> = { ...fields, updatedAt: new Date() };
      if (fields.email !== undefined) patch.email = fields.email?.trim().toLowerCase() || null;
      if (archived !== undefined) patch.archivedAt = archived ? new Date() : null;
      await tx
        .update(clients)
        .set(patch)
        .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, id)));
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action:
          archived === true ? 'client.archived' : archived === false ? 'client.restored' : 'client.updated',
        entityType: 'client',
        entityId: id,
        summary:
          archived === true
            ? `Archived client ${before.name}`
            : archived === false
              ? `Restored client ${before.name}`
              : `Updated client ${fields.name ?? before.name}`,
        data: { fields: Object.keys(fields) },
        requestId: ctx.requestId,
      });
    });
  }

  async addContact(ctx: Ctx, clientId: string, dto: ContactDto): Promise<Contact> {
    return this.db.transaction(async (tx) => {
      await this.getRow(tx, ctx.orgId, clientId);
      if (dto.isPrimary) {
        await tx
          .update(contacts)
          .set({ isPrimary: false })
          .where(and(eq(contacts.organizationId, ctx.orgId), eq(contacts.clientId, clientId)));
      }
      const [row] = await tx
        .insert(contacts)
        .values({
          organizationId: ctx.orgId,
          clientId,
          name: dto.name.trim(),
          email: dto.email?.trim().toLowerCase() || null,
          phone: dto.phone?.trim() || null,
          role: dto.role,
          isPrimary: dto.isPrimary ?? false,
        })
        .returning();
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'contact.created',
        entityType: 'client',
        entityId: clientId,
        summary: `Added contact ${row!.name} (${row!.role})`,
        requestId: ctx.requestId,
      });
      return {
        id: row!.id,
        name: row!.name,
        email: row!.email,
        phone: row!.phone,
        role: row!.role,
        isPrimary: row!.isPrimary,
      };
    });
  }

  async updateContact(ctx: Ctx, clientId: string, contactId: string, dto: ContactDto): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (dto.isPrimary) {
        await tx
          .update(contacts)
          .set({ isPrimary: false })
          .where(and(eq(contacts.organizationId, ctx.orgId), eq(contacts.clientId, clientId)));
      }
      const rows = await tx
        .update(contacts)
        .set({
          name: dto.name.trim(),
          email: dto.email?.trim().toLowerCase() || null,
          phone: dto.phone?.trim() || null,
          role: dto.role,
          isPrimary: dto.isPrimary ?? false,
        })
        .where(
          and(
            eq(contacts.organizationId, ctx.orgId),
            eq(contacts.clientId, clientId),
            eq(contacts.id, contactId),
          ),
        )
        .returning({ id: contacts.id });
      if (!rows.length) throw notFound('Contact');
    });
  }

  async removeContact(ctx: Ctx, clientId: string, contactId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const rows = await tx
        .delete(contacts)
        .where(
          and(
            eq(contacts.organizationId, ctx.orgId),
            eq(contacts.clientId, clientId),
            eq(contacts.id, contactId),
          ),
        )
        .returning({ name: contacts.name });
      if (!rows.length) throw notFound('Contact');
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'contact.removed',
        entityType: 'client',
        entityId: clientId,
        summary: `Removed contact ${rows[0]!.name}`,
        requestId: ctx.requestId,
      });
    });
  }
}
