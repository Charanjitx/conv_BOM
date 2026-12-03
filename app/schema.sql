CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS documents (
    id uuid PRIMARY KEY,
    batch_id uuid NOT NULL,
    filename text NOT NULL,
    content bytea NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'complete', 'failed')),
    result jsonb,
    error text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_queue ON documents (created_at, id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS documents_batch ON documents (batch_id);
CREATE TABLE IF NOT EXISTS chunks (
    document_id uuid REFERENCES documents(id) ON DELETE CASCADE,
    position integer NOT NULL,
    location text NOT NULL,
    body text NOT NULL,
    embedding vector(1536) NOT NULL,
    PRIMARY KEY (document_id, position)
);
CREATE TABLE IF NOT EXISTS bom_reviews (
    document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    row_index integer NOT NULL CHECK (row_index >= 0),
    decision text NOT NULL CHECK (decision IN ('pending', 'approved', 'excluded')),
    note text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_id, row_index)
);

CREATE TABLE IF NOT EXISTS stock_items (
    id uuid PRIMARY KEY,
    sku text NOT NULL UNIQUE,
    name text NOT NULL,
    unit text NOT NULL,
    currency char(3) NOT NULL,
    on_hand numeric(18,4) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
    reorder_point numeric(18,4) NOT NULL CHECK (reorder_point >= 0),
    target_level numeric(18,4) NOT NULL CHECK (target_level >= reorder_point),
    lead_days integer NOT NULL CHECK (lead_days >= 0)
);
CREATE TABLE IF NOT EXISTS stock_movements (
    id uuid PRIMARY KEY,
    item_id uuid NOT NULL REFERENCES stock_items(id),
    quantity numeric(18,4) NOT NULL CHECK (quantity <> 0),
    note text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_movement_item_date ON stock_movements(item_id, created_at DESC);
CREATE TABLE IF NOT EXISTS supplier_quotes (
    id uuid PRIMARY KEY,
    item_id uuid NOT NULL REFERENCES stock_items(id),
    supplier text NOT NULL,
    unit_price numeric(18,4) NOT NULL CHECK (unit_price > 0),
    quoted_on date NOT NULL,
    valid_until date NOT NULL CHECK (valid_until >= quoted_on)
);
CREATE INDEX IF NOT EXISTS supplier_quote_item_date ON supplier_quotes(item_id, quoted_on DESC);
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS embedding_profile text NOT NULL DEFAULT 'openai:text-embedding-3-small';
