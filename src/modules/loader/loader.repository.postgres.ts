import type { Db } from '../../shared/db/client.js';
import { withRetry } from '../../shared/db/retry.js';
import type {
  LoaderLicense,
  LoaderModel,
  LoaderRelease,
  LoaderRepository,
  LoaderSelf,
  LoaderSession,
} from './loader.repository.js';

// bigint comes back from postgres.js as a string: sizes are read as float8 (files are far below 2^53).
const MODEL_COLUMNS = (sql: Db): ReturnType<Db> => sql`
  key_id, game, path, size::float8 AS size, zsize::float8 AS zsize, sha256, created_at, retired_at`;
const SELF_COLUMNS = (sql: Db): ReturnType<Db> => sql`
  version, min_version, size::float8 AS size, sha256, created_at, is_current`;

interface SessionJoinRow extends LoaderSession {
  licKey: string;
  licHwid: string | null;
  licStatus: LoaderLicense['status'];
  licTier: LoaderLicense['tier'];
  licModel: LoaderLicense['model'];
  licExpiresAt: Date | null;
}

export function createPostgresLoaderRepository(sql: Db): LoaderRepository {
  const repository: LoaderRepository = {
    async findByKey(key) {
      // Served by the unique index licenses_key_key: one index lookup, no joins (SLA path).
      const [row] = await sql<LoaderLicense[]>`
        SELECT id, key, hwid, status, tier, model, expires_at FROM licenses WHERE key = ${key}`;
      return row ?? null;
    },

    bindHwid(key, hwid, now) {
      // Compare-and-set in one statement: under READ COMMITTED a concurrent UPDATE waits for the
      // row lock, then re-checks `hwid IS NULL` on the new row version and matches 0 rows.
      // Idempotent for the same hwid, so it is safe to retry.
      return withRetry('bindHwid', async () => {
        const [row] = await sql<LoaderLicense[]>`
          UPDATE licenses
          SET hwid = ${hwid},
              status = 'ACTIVE',
              activated_at = COALESCE(activated_at, ${now}),
              expires_at = COALESCE(expires_at, ${now}::timestamptz + make_interval(days => duration_days))
          WHERE key = ${key} AND hwid IS NULL AND status <> 'BANNED'
          RETURNING id, key, hwid, status, tier, model, expires_at`;
        return row ?? null;
      });
    },

    openSession({ tokenHash, licenseId, hwid, now }) {
      // ON CONFLICT DO NOTHING: a retried transaction finds its own row and changes nothing.
      return withRetry('openSession', () =>
        sql.begin(async (tx) => {
          await tx`
            UPDATE loader_sessions SET ended_at = ${now}, end_reason = 'replaced'
            WHERE license_id = ${licenseId} AND ended_at IS NULL AND token_hash <> ${tokenHash}`;
          await tx`
            INSERT INTO loader_sessions (token_hash, license_id, hwid, created_at, last_seen_at)
            VALUES (${tokenHash}, ${licenseId}, ${hwid}, ${now}, ${now})
            ON CONFLICT (token_hash) DO NOTHING`;
        }),
      );
    },

    async findSession(tokenHash) {
      const [row] = await sql<SessionJoinRow[]>`
        SELECT s.token_hash, s.license_id, s.hwid, s.created_at, s.last_seen_at, s.ended_at,
               s.end_reason,
               l.key AS lic_key, l.hwid AS lic_hwid, l.status AS lic_status, l.tier AS lic_tier,
               l.model AS lic_model, l.expires_at AS lic_expires_at
        FROM loader_sessions s JOIN licenses l ON l.id = s.license_id
        WHERE s.token_hash = ${tokenHash}`;
      if (!row) return null;
      return {
        session: {
          tokenHash: row.tokenHash,
          licenseId: row.licenseId,
          hwid: row.hwid,
          createdAt: row.createdAt,
          lastSeenAt: row.lastSeenAt,
          endedAt: row.endedAt,
          endReason: row.endReason,
        },
        license: {
          id: row.licenseId,
          key: row.licKey,
          hwid: row.licHwid,
          status: row.licStatus,
          tier: row.licTier,
          model: row.licModel,
          expiresAt: row.licExpiresAt,
        },
      };
    },

    async touchSession(tokenHash, now) {
      await sql`
        UPDATE loader_sessions SET last_seen_at = GREATEST(last_seen_at, ${now})
        WHERE token_hash = ${tokenHash} AND ended_at IS NULL`;
    },

    async endSession(tokenHash, reason, now) {
      await sql`
        UPDATE loader_sessions SET ended_at = ${now}, end_reason = ${reason}
        WHERE token_hash = ${tokenHash} AND ended_at IS NULL`;
    },

    async currentRelease() {
      const [row] = await sql<LoaderRelease[]>`
        SELECT release, manifest, created_at, is_current FROM loader_releases WHERE is_current`;
      return row ?? null;
    },

    publishRelease(manifest, now) {
      return withRetry('publishRelease', () =>
        sql.begin(async (tx) => {
          // Clear first: the partial unique index allows one current row at any moment.
          await tx`UPDATE loader_releases SET is_current = false WHERE is_current`;
          const [row] = await tx<LoaderRelease[]>`
            INSERT INTO loader_releases (release, manifest, created_at, is_current)
            VALUES (${manifest.release}, ${sql.json(JSON.parse(JSON.stringify(manifest)))}, ${now}, true)
            ON CONFLICT (release)
            DO UPDATE SET manifest = EXCLUDED.manifest, created_at = EXCLUDED.created_at, is_current = true
            RETURNING release, manifest, created_at, is_current`;
          if (!row) throw new Error('publishRelease returned no row');
          return row;
        }),
      );
    },

    setCurrentRelease(release) {
      return withRetry('setCurrentRelease', () =>
        sql.begin(async (tx) => {
          const [exists] = await tx`SELECT 1 FROM loader_releases WHERE release = ${release}`;
          if (!exists) return false;
          await tx`UPDATE loader_releases SET is_current = false WHERE is_current`;
          await tx`UPDATE loader_releases SET is_current = true WHERE release = ${release}`;
          return true;
        }),
      );
    },

    async currentModels(game) {
      return sql<LoaderModel[]>`
        SELECT ${MODEL_COLUMNS(sql)} FROM loader_models
        WHERE game = ${game} AND retired_at IS NULL ORDER BY created_at, key_id`;
    },

    async findModel(keyId) {
      const [row] = await sql<LoaderModel[]>`
        SELECT ${MODEL_COLUMNS(sql)} FROM loader_models WHERE key_id = ${keyId}`;
      return row ?? null;
    },

    publishModel(model, retireOthers, now) {
      return withRetry('publishModel', () =>
        sql.begin(async (tx) => {
          if (retireOthers) {
            await tx`
              UPDATE loader_models SET retired_at = ${now}
              WHERE game = ${model.game} AND retired_at IS NULL AND key_id <> ${model.keyId}`;
          }
          const [row] = await tx<LoaderModel[]>`
            INSERT INTO loader_models (key_id, game, path, size, zsize, sha256, created_at)
            VALUES (${model.keyId}, ${model.game}, ${model.path}, ${model.size}, ${model.zsize},
                    ${model.sha256}, ${now})
            ON CONFLICT (key_id) DO UPDATE SET
              game = EXCLUDED.game, path = EXCLUDED.path, size = EXCLUDED.size,
              zsize = EXCLUDED.zsize, sha256 = EXCLUDED.sha256, created_at = EXCLUDED.created_at,
              retired_at = NULL
            RETURNING ${MODEL_COLUMNS(sql)}`;
          if (!row) throw new Error('publishModel returned no row');
          return row;
        }),
      );
    },

    async retireModel(keyId, now) {
      const rows = await sql`
        UPDATE loader_models SET retired_at = ${now}
        WHERE key_id = ${keyId} AND retired_at IS NULL RETURNING key_id`;
      return rows.length > 0;
    },

    async currentSelf() {
      const [row] = await sql<LoaderSelf[]>`
        SELECT ${SELF_COLUMNS(sql)} FROM loader_self WHERE is_current`;
      return row ?? null;
    },

    publishSelf(self, now) {
      return withRetry('publishSelf', () =>
        sql.begin(async (tx) => {
          await tx`UPDATE loader_self SET is_current = false WHERE is_current`;
          const [row] = await tx<LoaderSelf[]>`
            INSERT INTO loader_self (version, min_version, size, sha256, created_at, is_current)
            VALUES (${self.version}, ${self.minVersion}, ${self.size}, ${self.sha256}, ${now}, true)
            ON CONFLICT (version) DO UPDATE SET
              min_version = EXCLUDED.min_version, size = EXCLUDED.size, sha256 = EXCLUDED.sha256,
              created_at = EXCLUDED.created_at, is_current = true
            RETURNING ${SELF_COLUMNS(sql)}`;
          if (!row) throw new Error('publishSelf returned no row');
          return row;
        }),
      );
    },
  };
  return repository;
}
