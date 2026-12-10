import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPostgresLoaderRepository } from '../../src/modules/loader/loader.repository.postgres.js';
import type {
  LoaderReleaseManifest,
  LoaderRepository,
  NewLoaderModel,
} from '../../src/modules/loader/loader.repository.js';
import { createDb, type Db } from '../../src/shared/db/client.js';
import type { LicenseRow } from '../../src/shared/db/rows.js';
import { generateLicenseKey } from '../../src/shared/license-key.js';
import { DAY_MS } from '../support/fixtures.js';

describe('postgres loader repository (real Postgres via Testcontainers)', () => {
  let sql: Db;
  let repo: LoaderRepository;
  const now = new Date('2030-01-01T00:00:00.000Z');

  beforeAll(() => {
    sql = createDb({ url: inject('databaseUrl'), max: 5, statementTimeoutMs: 5000 });
    repo = createPostgresLoaderRepository(sql);
  });
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  async function insertLicense(patch: Partial<LicenseRow> = {}): Promise<LicenseRow> {
    const row = {
      key: generateLicenseKey('ENGINE'),
      hwid: null,
      status: 'UNACTIVATED',
      tier: 'ENGINE',
      durationDays: 30,
      activatedAt: null,
      expiresAt: null,
      ...patch,
    };
    const [inserted] = await sql<LicenseRow[]>`
      INSERT INTO licenses (key, hwid, status, tier, duration_days, activated_at, expires_at)
      VALUES (${row.key}, ${row.hwid}, ${row.status}, ${row.tier}, ${row.durationDays},
              ${row.activatedAt}, ${row.expiresAt})
      RETURNING *`;
    if (!inserted) throw new Error('insert failed');
    return inserted;
  }

  it('findByKey returns the narrow read model with typed columns, or null', async () => {
    const license = await insertLicense({ durationDays: 7 });
    expect(await repo.findByKey(license.key)).toEqual({
      id: license.id,
      key: license.key,
      hwid: null,
      status: 'UNACTIVATED',
      tier: 'ENGINE',
      expiresAt: null,
    });
    const ready = await insertLicense({
      key: generateLicenseKey('READY_ENGINE'),
      tier: 'READY_ENGINE',
    });
    expect(await repo.findByKey(ready.key)).toMatchObject({ tier: 'READY_ENGINE' });
    expect(await repo.findByKey('APP-0000-0000-0000')).toBeNull();
  });

  it('bindHwid starts the term in SQL: expires_at = now + duration_days', async () => {
    const license = await insertLicense({ durationDays: 7 });
    const bound = await repo.bindHwid(license.key, 'HWID-PG-0001', now);
    expect(bound).toEqual({
      id: license.id,
      key: license.key,
      hwid: 'HWID-PG-0001',
      status: 'ACTIVE',
      tier: 'ENGINE',
      expiresAt: new Date(now.getTime() + 7 * DAY_MS),
    });
    const [row] = await sql<LicenseRow[]>`SELECT * FROM licenses WHERE id = ${license.id}`;
    expect(row?.activatedAt).toEqual(now);
  });

  it('bindHwid after a reset keeps the original term (COALESCE)', async () => {
    const activatedAt = new Date('2029-12-01T00:00:00.000Z');
    const expiresAt = new Date('2030-01-20T00:00:00.000Z');
    const license = await insertLicense({ status: 'ACTIVE', activatedAt, expiresAt });
    const bound = await repo.bindHwid(license.key, 'HWID-PG-0002', now);
    expect(bound?.expiresAt).toEqual(expiresAt);
  });

  it.each([
    ['already bound', { hwid: 'HWID-OTHER' } as Partial<LicenseRow>],
    ['banned', { status: 'BANNED' } as Partial<LicenseRow>],
  ])('bindHwid returns null and changes nothing when %s', async (_case, patch) => {
    const license = await insertLicense(patch);
    expect(await repo.bindHwid(license.key, 'HWID-PG-0003', now)).toBeNull();
    const [row] = await sql<LicenseRow[]>`SELECT * FROM licenses WHERE id = ${license.id}`;
    expect(row?.hwid ?? null).toBe(patch.hwid ?? null);
  });

  it('20 concurrent binds of one key from different devices: exactly one wins (row lock + recheck)', async () => {
    const license = await insertLicense();
    const devices = Array.from({ length: 20 }, (_, i) => `HWID-RACE-${String(i).padStart(4, '0')}`);

    const results = await Promise.all(devices.map((d) => repo.bindHwid(license.key, d, now)));

    const winners = results.filter((r) => r !== null);
    expect(winners).toHaveLength(1);
    const [row] = await sql<LicenseRow[]>`SELECT * FROM licenses WHERE id = ${license.id}`;
    expect(row?.hwid).toBe(winners[0]?.hwid);
  });

  describe('loader distribution tables (migrations/008)', () => {
    const file = (n: number): { path: string; size: number; zsize: number; sha256: string } => ({
      path: `f${n}.dll`,
      size: 3_000_000_000 + n, // above int4: sizes are bigint
      zsize: 1000 + n,
      sha256: n.toString(16).padStart(64, '0'),
    });

    it('sessions: a new one replaces the open ones of the license; end keeps the first reason', async () => {
      const license = await insertLicense({ hwid: 'HWID-PG-1', status: 'ACTIVE' });
      await repo.openSession({ tokenHash: 'h1', licenseId: license.id, hwid: 'HWID-PG-1', now });
      await repo.openSession({ tokenHash: 'h2', licenseId: license.id, hwid: 'HWID-PG-1', now });
      const first = await repo.findSession('h1');
      expect(first?.session).toMatchObject({ endReason: 'replaced', hwid: 'HWID-PG-1' });
      expect(first?.license).toMatchObject({ id: license.id, key: license.key, status: 'ACTIVE' });
      expect((await repo.findSession('h2'))?.session.endedAt).toBeNull();

      const later = new Date(now.getTime() + 5000);
      await repo.touchSession('h2', later);
      expect((await repo.findSession('h2'))?.session.lastSeenAt).toEqual(later);
      await repo.endSession('h2', 'logout', later);
      await repo.endSession('h2', 'banned', later);
      expect((await repo.findSession('h2'))?.session.endReason).toBe('logout');
      expect(await repo.findSession('nope')).toBeNull();
    });

    it('releases: one current at a time, rollback, bigint sizes come back as numbers', async () => {
      const manifest = (release: string): LoaderReleaseManifest => ({
        release,
        cuda: null,
        variants: { generic: { files: [file(1), file(2)] } },
      });
      expect(await repo.currentRelease()).toBeNull();
      await repo.publishRelease(manifest('1.0'), now);
      await repo.publishRelease(manifest('1.1'), now);
      expect((await repo.currentRelease())?.release).toBe('1.1');
      expect((await repo.currentRelease())?.manifest.variants.generic?.files[0]).toEqual(file(1));
      expect(await repo.setCurrentRelease('1.0')).toBe(true);
      expect((await repo.currentRelease())?.release).toBe('1.0');
      expect(await repo.setCurrentRelease('9.9')).toBe(false);
      expect((await repo.currentRelease())?.release).toBe('1.0');
    });

    it('models: publishing retires the game’s others; retire; find', async () => {
      const model = (keyId: string, n: number): NewLoaderModel => ({
        keyId,
        game: 'RW',
        ...file(n),
      });
      await repo.publishModel(model('RW_v1', 10), true, now);
      await repo.publishModel({ ...model('AL_v1', 11), game: 'AL' }, true, now);
      await repo.publishModel(model('RW_v2', 12), true, now);
      // Every game's current model, oldest first.
      expect((await repo.currentModels()).map((m) => m.keyId)).toEqual(['AL_v1', 'RW_v2']);
      expect(await repo.findModel('RW_v1')).toMatchObject({ retiredAt: now, size: file(10).size });
      expect(await repo.retireModel('RW_v2', now)).toBe(true);
      expect(await repo.retireModel('RW_v2', now)).toBe(false);
      expect((await repo.currentModels()).map((m) => m.keyId)).toEqual(['AL_v1']);

      // Published without retiring the others: both of the game are handed out.
      await repo.publishModel({ ...model('RW_v3', 15), game: 'RW' }, true, now);
      await repo.publishModel({ ...model('RW_v4', 16), game: 'RW' }, false, now);
      expect((await repo.currentModels()).map((m) => m.keyId)).toEqual(['AL_v1', 'RW_v3', 'RW_v4']);
      expect(await repo.findModel('nope')).toBeNull();

      // migrations/009: any game code of 2-8 capitals or digits, checked by the database too.
      await repo.publishModel({ ...model('CD_v1', 13), game: 'CD' }, true, now);
      expect(await repo.findModel('CD_v1')).toMatchObject({ game: 'CD' });
      await expect(
        repo.publishModel({ ...model('bad_v1', 14), game: 'cd' }, true, now),
      ).rejects.toThrow();
    });

    it('loader self: the last published is current', async () => {
      expect(await repo.currentSelf()).toBeNull();
      await repo.publishSelf(
        { version: '0.2', minVersion: '0.2', size: 10, sha256: file(20).sha256 },
        now,
      );
      await repo.publishSelf(
        { version: '0.3', minVersion: '0.2', size: 11, sha256: file(21).sha256 },
        now,
      );
      expect(await repo.currentSelf()).toMatchObject({
        version: '0.3',
        minVersion: '0.2',
        size: 11,
      });
    });
  });
});
