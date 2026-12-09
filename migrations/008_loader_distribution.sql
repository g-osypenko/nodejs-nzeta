-- 008_loader_distribution: the loader installs and updates the program and the ready model itself
-- (docs/product/loader-contract.md). Expand-only: new tables, nothing the previous release reads.
--
-- loader_sessions  one live session per license: the loader opens it with a handshake, the program
--                  keeps it with heartbeats. Only sha256 of the token is stored.
-- loader_releases  published program versions; the manifest lists every file by sha256.
-- loader_models    ready models (sealed NZM2 files); the key is derived from the server's secret.
-- loader_self      versions of the loader itself (self-update, minimum version).
-- The files themselves are on disk (LOADER_BLOB_DIR), addressed by sha256.

CREATE TABLE loader_sessions (
  token_hash   text PRIMARY KEY,
  license_id   uuid NOT NULL REFERENCES licenses (id) ON DELETE CASCADE,
  hwid         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  end_reason   text CHECK (end_reason IN ('replaced', 'timeout', 'logout', 'banned', 'expired', 'hwid_reset')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);

-- "Close the other open sessions of this license" on every handshake.
CREATE INDEX loader_sessions_open_by_license ON loader_sessions (license_id) WHERE ended_at IS NULL;

CREATE TABLE loader_releases (
  release    text PRIMARY KEY,
  manifest   jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  is_current boolean NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX loader_releases_one_current ON loader_releases (is_current) WHERE is_current;

CREATE TABLE loader_models (
  key_id     text PRIMARY KEY CHECK (key_id ~ '^[A-Za-z0-9_.-]{1,200}$'),
  game       text NOT NULL CHECK (game IN ('OW', 'RW', 'AL')),
  path       text NOT NULL,
  size       bigint NOT NULL CHECK (size >= 0),
  zsize      bigint NOT NULL CHECK (zsize >= 0),
  sha256     text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);

CREATE INDEX loader_models_current_by_game ON loader_models (game) WHERE retired_at IS NULL;

CREATE TABLE loader_self (
  version     text PRIMARY KEY,
  min_version text NOT NULL,
  size        bigint NOT NULL CHECK (size >= 0),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  is_current  boolean NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX loader_self_one_current ON loader_self (is_current) WHERE is_current;
