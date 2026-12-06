-- 003_plan_tiers: two products (Engine, Ready Engine), plan lifecycle and a planned lifetime plan.
-- Expand-only: every new column has a constant default (no table rewrite), so the previous
-- release keeps reading and inserting plans and licenses exactly as before.

ALTER TABLE plans
  ADD COLUMN tier   text NOT NULL DEFAULT 'ENGINE' CHECK (tier IN ('ENGINE', 'READY_ENGINE')),
  ADD COLUMN kind   text NOT NULL DEFAULT 'SUBSCRIPTION' CHECK (kind IN ('SUBSCRIPTION', 'LIFETIME')),
  -- ON_SALE: can be ordered; COMING_SOON: shown in the shop, cannot be ordered;
  -- RETIRED: hidden, kept only because old orders reference it.
  ADD COLUMN status text NOT NULL DEFAULT 'ON_SALE' CHECK (status IN ('ON_SALE', 'COMING_SOON', 'RETIRED'));

-- A lifetime plan has no term; a subscription always has one.
ALTER TABLE plans ALTER COLUMN duration_days DROP NOT NULL;
ALTER TABLE plans ADD CONSTRAINT plans_duration_matches_kind
  CHECK ((kind = 'LIFETIME') = (duration_days IS NULL));

-- The product a key unlocks; the loader gets it in the handshake. Old keys are Engine keys.
ALTER TABLE licenses
  ADD COLUMN tier text NOT NULL DEFAULT 'ENGINE' CHECK (tier IN ('ENGINE', 'READY_ENGINE'));
