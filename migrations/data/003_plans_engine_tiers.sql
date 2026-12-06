-- Plans of the two products. Quarterly = 3 months with a ~10 % discount, rounded to whole dollars.
-- Lifetime is announced but not sold yet (docs/product/lifetime-plan.md).
INSERT INTO plans (id, name, tier, kind, status, duration_days, price_cents) VALUES
  ('engine-monthly',   'Engine',       'ENGINE',       'SUBSCRIPTION', 'ON_SALE',     30,   1100),
  ('engine-quarterly', 'Engine',       'ENGINE',       'SUBSCRIPTION', 'ON_SALE',     90,   3000),
  ('ready-monthly',    'Ready Engine', 'READY_ENGINE', 'SUBSCRIPTION', 'ON_SALE',     30,   1600),
  ('ready-quarterly',  'Ready Engine', 'READY_ENGINE', 'SUBSCRIPTION', 'ON_SALE',     90,   4300),
  ('lifetime',         'Lifetime',     'READY_ENGINE', 'LIFETIME',     'COMING_SOON', NULL, 0)
ON CONFLICT (id) DO NOTHING;
