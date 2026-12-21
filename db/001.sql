CREATE TABLE IF NOT EXISTS accounts (
 id text PRIMARY KEY, email text UNIQUE, password text,
 profile jsonb NOT NULL, cart jsonb NOT NULL DEFAULT '{"lines":[],"constraints":{}}',
 revision integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS credentials (
 digest text PRIMARY KEY, owner text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 kind text NOT NULL, expires bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS confirmations (
 digest text PRIMARY KEY, owner text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 revision integer NOT NULL, expires bigint NOT NULL, stage integer NOT NULL
);
ALTER TABLE confirmations ADD COLUMN IF NOT EXISTS quote_digest text;
CREATE TABLE IF NOT EXISTS orders (
 id text PRIMARY KEY, owner text NOT NULL REFERENCES accounts(id),
 quote jsonb NOT NULL, created bigint NOT NULL, cancelled boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS orders_owner ON orders(owner,created DESC);
