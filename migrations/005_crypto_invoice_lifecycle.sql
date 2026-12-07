-- 005_crypto_invoice_lifecycle: a crypto invoice lives 30 minutes until money arrives, and we
-- remember which invoice paid the order (anything else received is refunded by hand).
-- Expand-only: nullable columns without defaults (no table rewrite); the previous release
-- neither reads nor writes them.

ALTER TABLE crypto_invoices
  -- When the quote (amount with the network fee) stops being offered. An invoice that received
  -- money never expires. Choosing the same network again renews it: same address, fresh amount.
  ADD COLUMN expires_at timestamptz,
  -- Set in the transaction that marked the order PAID with the receipts of this invoice.
  ADD COLUMN paid_at    timestamptz;
