import { Inject, Injectable } from '@nestjs/common';
import type { AvailabilityBlock, Resource, ServiceItem } from '@clientflow/shared';
import { and, asc, eq, gt, lt } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { badRequest, notFound } from '../common/errors';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { ClockService } from '../infra/clock.service';
import { availabilityBlocks, availabilityRules, memberships, resources, services } from '../db/schema';
import type { AvailabilityBlockDto, ResourceDto, ServiceDto } from './tenants.dto';

function toService(s: typeof services.$inferSelect): ServiceItem {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    kind: s.kind,
    unitLabel: s.unitLabel,
    unitPriceMinor: s.unitPriceMinor,
    defaultQuantityX100: s.defaultQuantityX100,
    taxable: s.taxable,
    inclusions: s.inclusions,
    durationMinutes: s.durationMinutes,
    active: s.active,
    sortOrder: s.sortOrder,
  };
}

/** Services, packages, bookable resources and their availability. */
@Injectable()
export class CatalogService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async listServices(ctx: Ctx, includeInactive = false): Promise<ServiceItem[]> {
    const rows = await this.db
      .select()
      .from(services)
      .where(
        includeInactive
          ? eq(services.organizationId, ctx.orgId)
          : and(eq(services.organizationId, ctx.orgId), eq(services.active, true)),
      )
      .orderBy(asc(services.sortOrder), asc(services.name));
    return rows.map(toService);
  }

  async saveService(ctx: Ctx, dto: ServiceDto, id?: string): Promise<ServiceItem> {
    return this.db.transaction(async (tx) => {
      const values = {
        name: dto.name.trim(),
        description: dto.description ?? null,
        kind: dto.kind,
        unitLabel: dto.unitLabel,
        unitPriceMinor: dto.unitPriceMinor,
        defaultQuantityX100: dto.defaultQuantityX100,
        taxable: dto.taxable,
        inclusions: dto.inclusions.map((i) => i.trim()).filter(Boolean),
        durationMinutes: dto.durationMinutes ?? null,
        active: dto.active ?? true,
        sortOrder: dto.sortOrder ?? 0,
      };
      const [row] = id
        ? await tx
            .update(services)
            .set({ ...values, updatedAt: new Date() })
            .where(and(eq(services.organizationId, ctx.orgId), eq(services.id, id)))
            .returning()
        : await tx
            .insert(services)
            .values({ ...values, organizationId: ctx.orgId })
            .returning();
      if (!row) throw notFound('Service');
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: id ? 'service.updated' : 'service.created',
        entityType: 'service',
        entityId: row.id,
        summary: `${id ? 'Updated' : 'Added'} ${row.kind} “${row.name}”`,
        data: { unitPriceMinor: row.unitPriceMinor, active: row.active },
        requestId: ctx.requestId,
      });
      return toService(row);
    });
  }

  async getService(tx: DbOrTx, orgId: string, id: string) {
    const [row] = await tx
      .select()
      .from(services)
      .where(and(eq(services.organizationId, orgId), eq(services.id, id)));
    if (!row) throw notFound('Service');
    return row;
  }

  async listResources(orgId: string): Promise<Resource[]> {
    const [rows, rules] = await Promise.all([
      this.db
        .select()
        .from(resources)
        .where(eq(resources.organizationId, orgId))
        .orderBy(asc(resources.createdAt)),
      this.db.select().from(availabilityRules).where(eq(availabilityRules.organizationId, orgId)),
    ]);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      userId: r.userId,
      active: r.active,
      availability: rules
        .filter((rule) => rule.resourceId === r.id)
        .sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute)
        .map((rule) => ({ weekday: rule.weekday, startMinute: rule.startMinute, endMinute: rule.endMinute })),
    }));
  }

  async saveResource(ctx: Ctx, dto: ResourceDto, id?: string): Promise<Resource> {
    await this.db.transaction(async (tx) => {
      if (dto.userId) {
        const [m] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(and(eq(memberships.organizationId, ctx.orgId), eq(memberships.userId, dto.userId)));
        if (!m) throw badRequest('INVALID_USER', 'Linked person must be a member of this workspace');
      }
      for (const rule of dto.availability ?? []) {
        if (rule.endMinute <= rule.startMinute)
          throw badRequest('INVALID_HOURS', 'Availability must end after it starts');
      }
      const [row] = id
        ? await tx
            .update(resources)
            .set({
              name: dto.name.trim(),
              kind: dto.kind,
              userId: dto.userId ?? null,
              active: dto.active ?? true,
            })
            .where(and(eq(resources.organizationId, ctx.orgId), eq(resources.id, id)))
            .returning()
        : await tx
            .insert(resources)
            .values({
              organizationId: ctx.orgId,
              name: dto.name.trim(),
              kind: dto.kind,
              userId: dto.userId ?? null,
              active: dto.active ?? true,
            })
            .returning();
      if (!row) throw notFound('Resource');
      if (dto.availability) {
        await tx
          .delete(availabilityRules)
          .where(
            and(eq(availabilityRules.organizationId, ctx.orgId), eq(availabilityRules.resourceId, row.id)),
          );
        if (dto.availability.length) {
          await tx
            .insert(availabilityRules)
            .values(dto.availability.map((a) => ({ ...a, organizationId: ctx.orgId, resourceId: row.id })));
        }
      }
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: id ? 'resource.updated' : 'resource.created',
        entityType: 'resource',
        entityId: row.id,
        summary: `${id ? 'Updated' : 'Added'} ${row.kind} “${row.name}”${dto.availability ? ' and its working hours' : ''}`,
        requestId: ctx.requestId,
      });
    });
    const all = await this.listResources(ctx.orgId);
    return id ? all.find((r) => r.id === id)! : all[all.length - 1]!;
  }

  async listBlocks(orgId: string, from: Date, to: Date): Promise<AvailabilityBlock[]> {
    const rows = await this.db
      .select()
      .from(availabilityBlocks)
      .where(
        and(
          eq(availabilityBlocks.organizationId, orgId),
          lt(availabilityBlocks.startsAt, to),
          gt(availabilityBlocks.endsAt, from),
        ),
      )
      .orderBy(asc(availabilityBlocks.startsAt));
    return rows.map((b) => ({
      id: b.id,
      resourceId: b.resourceId,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      reason: b.reason,
    }));
  }

  /** Blocked-out time that has not ended yet, soonest first (studio clock). */
  async upcomingBlocks(ctx: Ctx): Promise<AvailabilityBlock[]> {
    const now = await this.clock.refresh();
    const rows = await this.db
      .select()
      .from(availabilityBlocks)
      .where(and(eq(availabilityBlocks.organizationId, ctx.orgId), gt(availabilityBlocks.endsAt, now)))
      .orderBy(asc(availabilityBlocks.startsAt))
      .limit(200);
    return rows.map((r) => ({
      id: r.id,
      resourceId: r.resourceId,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      reason: r.reason,
    }));
  }

  async addBlock(ctx: Ctx, dto: AvailabilityBlockDto): Promise<AvailabilityBlock> {
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    if (endsAt <= startsAt) throw badRequest('INVALID_RANGE', 'The end must be after the start');
    return this.db.transaction(async (tx) => {
      const [res] = await tx
        .select()
        .from(resources)
        .where(and(eq(resources.organizationId, ctx.orgId), eq(resources.id, dto.resourceId)));
      if (!res) throw notFound('Resource');
      const [row] = await tx
        .insert(availabilityBlocks)
        .values({
          organizationId: ctx.orgId,
          resourceId: dto.resourceId,
          startsAt,
          endsAt,
          reason: dto.reason.trim(),
          createdBy: ctx.userId,
        })
        .returning();
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'availability.blocked',
        entityType: 'resource',
        entityId: dto.resourceId,
        summary: `Blocked time for ${res.name}: ${dto.reason.trim()}`,
        data: { startsAt: dto.startsAt, endsAt: dto.endsAt },
        requestId: ctx.requestId,
      });
      return {
        id: row!.id,
        resourceId: row!.resourceId,
        startsAt: row!.startsAt,
        endsAt: row!.endsAt,
        reason: row!.reason,
      };
    });
  }

  async removeBlock(ctx: Ctx, id: string): Promise<void> {
    const rows = await this.db
      .delete(availabilityBlocks)
      .where(and(eq(availabilityBlocks.organizationId, ctx.orgId), eq(availabilityBlocks.id, id)))
      .returning({ resourceId: availabilityBlocks.resourceId, reason: availabilityBlocks.reason });
    if (!rows.length) throw notFound('Blocked time');
    await this.audit.record(this.db, {
      organizationId: ctx.orgId,
      actor: userActor(ctx),
      action: 'availability.unblocked',
      entityType: 'resource',
      entityId: rows[0]!.resourceId,
      summary: `Removed blocked time: ${rows[0]!.reason}`,
      requestId: ctx.requestId,
    });
  }
}
