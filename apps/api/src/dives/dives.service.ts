import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { createDiveRepository, getPrismaClient, type UserScope } from '@mydivelog/db';
import {
  computeIntervals,
  decodeProfile,
  depthHistogram,
  divesByMonth,
  divesByYear,
  longestStreak,
  nextMilestone,
  outOfOrderDives,
  renumberDives,
  renumberPlan,
  summarizeLog,
} from '@mydivelog/domain';
import { divesDateRange } from '@mydivelog/contracts';
import type { CreateDive, ListDivesQuery, UpdateDive } from '@mydivelog/contracts';
import { notFound } from '../common/problem-details.ts';
import { StorageService } from '../storage/storage.service.ts';

/**
 * `startTimeLocal` is a wall-clock time with no zone — the time the diver
 * remembers. `new Date('2026-03-06T19:07:42')` would parse it in whatever zone
 * the server happens to run in, so the stored value would depend on the machine.
 * Appending Z pins it, and the column is `timestamp without time zone`, so the
 * wall clock is what round-trips.
 */
const wallClock = (iso: string): Date => new Date(iso.endsWith('Z') ? iso : `${iso}Z`);

/** The query string as repository filters. Cursor and limit are paging, not filtering. */
const filtersFor = (query: ListDivesQuery) => ({
  ...divesDateRange(query),
  ...(query.siteId ? { siteId: query.siteId } : {}),
  ...(query.tripId ? { tripId: query.tripId } : {}),
  ...(query.hasProfile !== undefined ? { hasProfile: query.hasProfile } : {}),
  ...(query.minDepthM !== undefined ? { minDepthM: query.minDepthM } : {}),
  ...(query.maxDepthM !== undefined ? { maxDepthM: query.maxDepthM } : {}),
  ...(query.tag?.length ? { tagSlugs: query.tag } : {}),
  ...(query.q ? { q: query.q } : {}),
  sort: query.sort,
  ...(query.cursor ? { cursor: query.cursor } : {}),
});

@Injectable()
export class DivesService {
  private readonly prisma = getPrismaClient();
  private readonly repo = createDiveRepository(getPrismaClient());

  constructor(private readonly storage: StorageService) {}

  async list(scope: UserScope, query: ListDivesQuery) {
    const filters = filtersFor(query);
    const rows = await this.repo.list(scope, { ...filters, limit: query.limit });

    // The repository fetches one extra row so the caller can tell whether more
    // exist without a second count query.
    const hasMore = rows.length > query.limit;
    const data = hasMore ? rows.slice(0, query.limit) : rows;

    return {
      data,
      nextCursor: hasMore ? (data.at(-1)?.id ?? null) : null,
      // Counted only when asked. See the repository: it is a second query, and
      // most callers page rather than count.
      ...(query.withTotal ? { total: await this.repo.count(scope, filters) } : {}),
    };
  }

  async facets(scope: UserScope) {
    return this.repo.facets(scope);
  }

  async get(scope: UserScope, id: string) {
    // 404 rather than 403: another user's dive must not be distinguishable from
    // one that does not exist.
    const dive = await this.repo.findDetailById(scope, id);
    if (!dive) throw notFound('Dive');

    const sourceById = new Map(dive.sources.map((source) => [source.id, source]));
    const { sources, provenance, tags, buddies, site, profile, ...rest } = dive;
    const dateOnly = new Set(
      provenance
        .filter((row) => row.fieldPath === 'startTimeKnown' && row.value === false)
        .map((row) => row.sourceId),
    );

    return {
      ...rest,
      site: site
        ? {
            id: site.id,
            name: site.name,
            latitude: site.latitude,
            longitude: site.longitude,
          }
        : null,
      tags: tags.map((t) => ({ slug: t.tag.slug, label: t.tag.label })),
      buddies: buddies.map((b) => b.buddy.displayName),
      profile: profile
        ? {
            sampleCount: profile.sampleCount,
            maxDepthM: profile.maxDepthM,
            avgDepthM: profile.avgDepthM,
            durationS: profile.durationS,
            minTempC: profile.minTempC,
            maxTempC: profile.maxTempC,
            channels: profile.channels,
          }
        : null,
      sources: sources.map((source) => ({
        sourceKind: source.sourceKind,
        sourceRef: source.sourceRef,
        recordedAt: source.recordedAt,
        dateOnly: dateOnly.has(source.id),
      })),
      // Flattened with the source's kind attached, because a source id means
      // nothing to a diver and "your spreadsheet" means everything.
      //
      // A source that gave only a date is reported as having given a date. Its
      // midnight is ours, and so is the `startTimeKnown` row recording that.
      provenance: provenance
        .filter(
          (row) =>
            row.fieldPath !== 'startTimeKnown' &&
            !(row.fieldPath === 'startTimeUtc' && dateOnly.has(row.sourceId)),
        )
        .map((row) => ({
          fieldPath: row.fieldPath,
          value:
            row.fieldPath === 'startTimeLocal' &&
            dateOnly.has(row.sourceId) &&
            typeof row.value === 'string'
              ? row.value.replace(/T.*$/, '')
              : row.value,
          isSelected: row.isSelected,
          sourceKind: sourceById.get(row.sourceId)?.sourceKind ?? 'unknown',
          sourceRef: sourceById.get(row.sourceId)?.sourceRef ?? null,
          recordedAt: sourceById.get(row.sourceId)?.recordedAt ?? row.diveId,
        })),
    };
  }

  /**
   * The decoded depth profile.
   *
   * Its own request because the samples are large and most views do not need
   * them — a dive that has a profile should still list at the speed of one
   * that does not.
   */
  async profile(scope: UserScope, id: string) {
    const dive = await this.repo.findDetailById(scope, id);
    if (!dive?.profile) throw notFound('Profile');

    const blob = await this.storage.getProfile(dive.profile.storageKey);
    return decodeProfile(blob);
  }

  async create(scope: UserScope, input: CreateDive) {
    return this.repo.create(scope, {
      id: randomUUID(),
      ...input,
      startTimeUtc: new Date(input.startTimeUtc),
      startTimeLocal: wallClock(input.startTimeLocal),
    } as Parameters<typeof this.repo.create>[1]);
  }

  async update(scope: UserScope, id: string, input: UpdateDive) {
    const patch: Record<string, unknown> = { ...input };
    if (input.startTimeUtc) patch['startTimeUtc'] = new Date(input.startTimeUtc);
    if (input.startTimeLocal) {
      patch['startTimeLocal'] = wallClock(input.startTimeLocal);
      // Supplying a time is what makes it known, unless the caller says not.
      patch['startTimeKnown'] = input.startTimeKnown ?? true;
    }

    const updated = await this.repo.update(scope, id, patch as never);
    if (!updated) throw notFound('Dive');
    return updated;
  }

  async remove(scope: UserScope, id: string) {
    if (!(await this.repo.softDelete(scope, id))) throw notFound('Dive');
  }

  async restore(scope: UserScope, id: string) {
    if (!(await this.repo.restore(scope, id))) throw notFound('Dive');
    return this.get(scope, id);
  }

  /**
   * Renumbering is a two-phase update inside one transaction: the uniqueness
   * index is partial and therefore cannot be deferred, so a single shift
   * collides with itself. See packages/domain renumberPlan.
   */
  async renumber(scope: UserScope, startAt: number) {
    const all = await this.prisma.dive.findMany({
      where: { userId: scope.userId, deletedAt: null },
      select: { id: true, startTimeUtc: true, diveNumber: true },
    });
    const changes = renumberDives(all, startAt);
    const changed = await this.repo.applyRenumbering(scope, renumberPlan(changes));
    return { changed, changes };
  }

  /**
   * Whether dive numbers still run with the dates, and what fixing it costs.
   *
   * Read on the page a diver lands on after an import, so it is one query and
   * two pure functions rather than anything clever.
   */
  async numbering(scope: UserScope) {
    const all = await this.prisma.dive.findMany({
      where: { userId: scope.userId, deletedAt: null },
      select: { id: true, startTimeUtc: true, diveNumber: true },
    });
    const outOfOrder = outOfOrderDives(all);
    return {
      chronological: outOfOrder.length === 0,
      outOfOrder: outOfOrder.length,
      // Renumbering closes gaps as well as fixing order, so it touches more
      // dives than are strictly wrong. Saying so is the difference between an
      // honest button and a surprising one.
      wouldChange: renumberDives(all).length,
      diveCount: all.length,
    };
  }

  async summary(scope: UserScope) {
    const rows = await this.prisma.dive.findMany({
      where: { userId: scope.userId, deletedAt: null },
      select: { durationS: true, maxDepthM: true },
    });
    return summarizeLog(rows);
  }

  /**
   * Everything the stats page draws, from one pass over the log.
   *
   * One query rather than five endpoints: the aggregations are pure functions
   * over the same rows, and a page that made five round trips to compute
   * numbers from identical data would be slower and could show five mutually
   * inconsistent answers if a dive were added between them.
   *
   * `bucketM` comes from the caller because a histogram bucketed at 5 m and
   * relabelled in feet has boundaries of 16.4 and 32.8 ft, which is nobody's
   * mental model of depth.
   */
  async overview(scope: UserScope, bucketM: number) {
    const rows = await this.prisma.dive.findMany({
      where: { userId: scope.userId, deletedAt: null },
      select: { startTimeLocal: true, durationS: true, maxDepthM: true },
      orderBy: { startTimeUtc: 'asc' },
    });

    const totals = summarizeLog(rows);
    const streak = longestStreak(rows);

    return {
      totals,
      byYear: divesByYear(rows),
      byMonth: divesByMonth(rows),
      depthHistogram: depthHistogram(rows, bucketM),
      milestone: nextMilestone(totals.diveCount) ?? null,
      streak: streak ?? null,
      firstDive: rows[0]?.startTimeLocal ?? null,
      lastDive: rows.at(-1)?.startTimeLocal ?? null,
    };
  }

  /** Surface intervals and repetition indices, derived rather than stored. */
  async intervals(scope: UserScope) {
    const rows = await this.prisma.dive.findMany({
      where: { userId: scope.userId, deletedAt: null },
      select: {
        id: true,
        startTimeUtc: true,
        startTimeKnown: true,
        diveNumber: true,
        durationS: true,
        tzOffsetMinutes: true,
      },
    });
    return computeIntervals(rows);
  }
}
