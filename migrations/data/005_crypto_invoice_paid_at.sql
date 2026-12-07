-- Invoices that paid an order before 005: the crypto payment event names them (crypto:<invoice>:<txid>).
UPDATE crypto_invoices i
SET paid_at = e.received_at
FROM payment_events e
WHERE e.event_id LIKE 'crypto:' || i.id || ':%'
  AND i.id IN (
    SELECT i2.id FROM crypto_invoices i2
    JOIN payment_events e2 ON e2.event_id LIKE 'crypto:' || i2.id || ':%'
    WHERE i2.paid_at IS NULL
    LIMIT 1000
  );
