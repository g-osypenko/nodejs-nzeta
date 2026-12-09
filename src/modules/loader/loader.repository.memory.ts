import type { MemoryStore } from '../../shared/db/memory-store.js';
import type { LicenseRow } from '../../shared/db/rows.js';
import type { LoaderLicense, LoaderModel, LoaderRepository } from './loader.repository.js';

const toLoaderLicense = (l: LicenseRow): LoaderLicense => ({
  id: l.id,
  key: l.key,
  hwid: l.hwid,
  status: l.status,
  tier: l.tier,
  model: l.model,
  expiresAt: l.expiresAt,
});

/** Copies out of the store, so a caller never mutates a stored row. */
const clone = <T>(value: T): T => structuredClone(value);

export function createMemoryLoaderRepository(store: MemoryStore): LoaderRepository {
  const byKey = (key: string): LicenseRow | undefined =>
    [...store.licenses.values()].find((l) => l.key === key);

  // Every method below checks and writes without an await in between == atomic on the single JS thread.
  const repository: LoaderRepository = {
    async findByKey(key) {
      const row = byKey(key);
      return row ? toLoaderLicense(row) : null;
    },

    async bindHwid(key, hwid, now) {
      const row = byKey(key);
      if (!row || row.hwid !== null || row.status === 'BANNED') return null;
      const bound: LicenseRow = {
        ...row,
        hwid,
        status: 'ACTIVE',
        activatedAt: row.activatedAt ?? now,
        expiresAt: row.expiresAt ?? new Date(now.getTime() + row.durationDays * 86_400_000),
      };
      store.licenses.set(row.id, bound);
      return toLoaderLicense(bound);
    },

    async openSession({ tokenHash, licenseId, hwid, now }) {
      for (const [hash, s] of store.loaderSessions) {
        if (s.licenseId === licenseId && s.endedAt === null)
          store.loaderSessions.set(hash, { ...s, endedAt: now, endReason: 'replaced' });
      }
      store.loaderSessions.set(tokenHash, {
        tokenHash,
        licenseId,
        hwid,
        createdAt: now,
        lastSeenAt: now,
        endedAt: null,
        endReason: null,
      });
    },

    async findSession(tokenHash) {
      const session = store.loaderSessions.get(tokenHash);
      const license = session ? store.licenses.get(session.licenseId) : undefined;
      return session && license
        ? { session: clone(session), license: toLoaderLicense(license) }
        : null;
    },

    async touchSession(tokenHash, now) {
      const s = store.loaderSessions.get(tokenHash);
      if (s && s.endedAt === null) store.loaderSessions.set(tokenHash, { ...s, lastSeenAt: now });
    },

    async endSession(tokenHash, reason, now) {
      const s = store.loaderSessions.get(tokenHash);
      if (s && s.endedAt === null)
        store.loaderSessions.set(tokenHash, { ...s, endedAt: now, endReason: reason });
    },

    async currentRelease() {
      const current = [...store.loaderReleases.values()].find((r) => r.isCurrent);
      return current ? clone(current) : null;
    },

    async publishRelease(manifest, now) {
      for (const [name, r] of store.loaderReleases)
        if (r.isCurrent) store.loaderReleases.set(name, { ...r, isCurrent: false });
      const release = { release: manifest.release, manifest, createdAt: now, isCurrent: true };
      store.loaderReleases.set(manifest.release, clone(release));
      return release;
    },

    async setCurrentRelease(release) {
      const target = store.loaderReleases.get(release);
      if (!target) return false;
      for (const [name, r] of store.loaderReleases)
        store.loaderReleases.set(name, { ...r, isCurrent: name === release });
      return true;
    },

    async currentModels(game) {
      return [...store.loaderModels.values()]
        .filter((m) => m.game === game && m.retiredAt === null)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clone);
    },

    async findModel(keyId) {
      const model = store.loaderModels.get(keyId);
      return model ? clone(model) : null;
    },

    async publishModel(model, retireOthers, now) {
      if (retireOthers) {
        for (const [id, m] of store.loaderModels) {
          if (m.game === model.game && m.retiredAt === null && id !== model.keyId)
            store.loaderModels.set(id, { ...m, retiredAt: now });
        }
      }
      const stored: LoaderModel = { ...model, createdAt: now, retiredAt: null };
      store.loaderModels.set(model.keyId, stored);
      return clone(stored);
    },

    async retireModel(keyId, now) {
      const m = store.loaderModels.get(keyId);
      if (!m || m.retiredAt !== null) return false;
      store.loaderModels.set(keyId, { ...m, retiredAt: now });
      return true;
    },

    async currentSelf() {
      const current = [...store.loaderSelf.values()].find((s) => s.isCurrent);
      return current ? clone(current) : null;
    },

    async publishSelf(self, now) {
      for (const [v, s] of store.loaderSelf)
        if (s.isCurrent) store.loaderSelf.set(v, { ...s, isCurrent: false });
      const stored = { ...self, createdAt: now, isCurrent: true };
      store.loaderSelf.set(self.version, stored);
      return clone(stored);
    },
  };
  return repository;
}
