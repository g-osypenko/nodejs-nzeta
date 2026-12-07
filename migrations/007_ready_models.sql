-- 007_ready_models: a Ready Engine purchase includes one ready model, chosen before payment.
-- The order keeps the choice, the license it issues keeps it too, and the key carries the model
-- code as its prefix (OW-, RW-, AL-); the loader downloads that model after the key is entered.
-- Expand-only: nullable columns without a default, so the previous release keeps inserting orders
-- and licenses as before (their model stays NULL: Engine, or a Ready Engine key issued by an admin).

ALTER TABLE orders
  ADD COLUMN model text CHECK (model IN ('OW', 'RW', 'AL'));

ALTER TABLE licenses
  ADD COLUMN model text CHECK (model IN ('OW', 'RW', 'AL'));
