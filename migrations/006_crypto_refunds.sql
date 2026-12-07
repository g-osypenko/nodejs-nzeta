-- 006_crypto_refunds: the admin marks extra crypto money as refunded (by hand, outside the app).
-- Expand-only: nullable columns without defaults; the previous release never reads them.

ALTER TABLE crypto_invoices
  -- Total refunded from this invoice so far; money that arrives later shows up as extra again.
  ADD COLUMN refunded_coin numeric(20, 6) CHECK (refunded_coin >= 0),
  ADD COLUMN refunded_at   timestamptz,
  -- Free text from the admin, e.g. the refund transaction id.
  ADD COLUMN refund_note   text;
