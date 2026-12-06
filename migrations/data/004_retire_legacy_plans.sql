-- The first price list is no longer sold. Rows stay: orders.plan_id references them.
UPDATE plans SET status = 'RETIRED'
WHERE id IN ('monthly', 'quarterly', 'yearly') AND status <> 'RETIRED';
