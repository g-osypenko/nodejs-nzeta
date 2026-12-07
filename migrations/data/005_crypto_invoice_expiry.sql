-- Invoices created before 005 expire 30 minutes after creation, like new ones.
UPDATE crypto_invoices
SET expires_at = created_at + interval '30 minutes'
WHERE id IN (SELECT id FROM crypto_invoices WHERE expires_at IS NULL LIMIT 1000);
