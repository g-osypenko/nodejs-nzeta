-- 004_crypto_invoices: paying an order in crypto through a payment provider (PayGate.to).
-- Expand-only: two new tables the previous release never reads.

-- One deposit address per order and network; switching the network creates another invoice.
CREATE TABLE crypto_invoices (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id   uuid NOT NULL REFERENCES orders (id),
  method     text NOT NULL,                                  -- provider coin id, e.g. trc20_usdt
  amount_due numeric(20, 6) NOT NULL CHECK (amount_due > 0), -- price + provider and network fees
  address_in text NOT NULL,                                  -- where the buyer sends the coins
  ipn_token  text NOT NULL,                                  -- provider reference for status checks
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crypto_invoices_order_method_key UNIQUE (order_id, method)
);

-- Every incoming transaction, credited once; several partial payments add up.
CREATE TABLE crypto_receipts (
  invoice_id  uuid NOT NULL REFERENCES crypto_invoices (id),
  txid        text NOT NULL,
  value_coin  numeric(20, 6) NOT NULL CHECK (value_coin >= 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invoice_id, txid)
);
