-- 009_ready_engine_every_model: since 2026-12-10 a Ready Engine key opens every ready model
-- (docs/product/loader-contract.md), so nothing ties an order or a license to one game any more.
--
-- Contract: drops orders.model and licenses.model (migration 007). The release before this one
-- (da7177e, live on neuzeta.com) already writes no model and reads these rows only through
-- SELECT * / RETURNING *, so it keeps working while this runs (ADR 0007). The production
-- database never held a value in them: it was created after the change.
--
-- Expand: loader_models.game accepts any game code (2-8 capitals or digits) instead of OW / RW /
-- AL only, so a model of a new game (CoD, CS2 ...) is published without another migration. The
-- looser check is added NOT VALID, then validated without blocking writes; the old rows match it.

ALTER TABLE orders DROP COLUMN model;

ALTER TABLE licenses DROP COLUMN model;

ALTER TABLE loader_models
  DROP CONSTRAINT loader_models_game_check,
  ADD CONSTRAINT loader_models_game_check CHECK (game ~ '^[A-Z0-9]{2,8}$') NOT VALID;

ALTER TABLE loader_models VALIDATE CONSTRAINT loader_models_game_check;
