CREATE SCHEMA food;

CREATE TYPE measurement_unit AS ENUM ('г', 'мл', 'шт');
CREATE TYPE entry_type AS ENUM ('purchase', 'initial', 'gift');
CREATE TYPE recipe_category AS ENUM (
    'breakfast', 'main_course', 'soup', 'salad', 'snack', 'dessert', 'drink'
);

CREATE TABLE users (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    login text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    display_name text NOT NULL,
    CHECK (login ~ '[^[:space:]]'),
    CHECK (password_hash ~ '[^[:space:]]'),
    CHECK (display_name ~ '[^[:space:]]')
);

CREATE TABLE categories (
    id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE CHECK (btrim(name) <> '')
);

CREATE TABLE write_off_reasons (
    id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE,
    is_loss boolean NOT NULL
);

CREATE TABLE products (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL CHECK (name ~ '[^[:space:]]'),
    category_id smallint NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
    unit measurement_unit NOT NULL,
    is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE stock_entries (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    received_at timestamptz NOT NULL,
    entry_type entry_type NOT NULL DEFAULT 'purchase',
    removed_at timestamptz
);

CREATE TABLE product_batches (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entry_id integer NOT NULL REFERENCES stock_entries (id) ON DELETE RESTRICT,
    product_id integer NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    initial_qty numeric(14, 3) NOT NULL CHECK (initial_qty > 0 AND initial_qty <> 'NaN'::numeric),
    remaining_qty numeric(14, 3) NOT NULL CHECK (remaining_qty BETWEEN 0 AND initial_qty),
    total_cost numeric(14, 2) CHECK (total_cost >= 0 AND total_cost <> 'NaN'::numeric),
    expires_on date,
    comment text CHECK (char_length(comment) <= 300),
    removed_at timestamptz
);

CREATE TABLE recipes (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    author_id integer REFERENCES users (id) ON DELETE RESTRICT,
    name text NOT NULL CONSTRAINT recipe_name_ok
        CHECK (char_length(name) <= 100 AND name ~ '[^[:space:]]'),
    base_portions integer NOT NULL DEFAULT 1 CHECK (base_portions > 0),
    instructions text,
    is_active boolean NOT NULL DEFAULT true,
    category recipe_category,
    cooking_time_minutes smallint CHECK (cooking_time_minutes > 0)
);

CREATE TABLE recipe_ingredients (
    recipe_id integer NOT NULL REFERENCES recipes (id) ON DELETE CASCADE,
    product_id integer NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    qty numeric(14, 3) NOT NULL CHECK (qty > 0 AND qty <> 'NaN'::numeric),
    PRIMARY KEY (recipe_id, product_id)
);

CREATE TABLE cookings (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    recipe_id integer NOT NULL REFERENCES recipes (id) ON DELETE RESTRICT,
    portions integer NOT NULL CHECK (portions > 0),
    cooked_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    recipe_name text NOT NULL,
    cancelled_at timestamptz
);

CREATE TABLE write_offs (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    reason_id smallint NOT NULL REFERENCES write_off_reasons (id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    comment text,
    cancelled_at timestamptz,
    CONSTRAINT write_off_comment_length CHECK (char_length(comment) <= 300 OR cancelled_at IS NOT NULL)
);

CREATE TABLE batch_usage (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id integer NOT NULL REFERENCES product_batches (id) ON DELETE RESTRICT,
    qty numeric(14, 3) NOT NULL CHECK (qty > 0 AND qty <> 'NaN'::numeric),
    cooking_id integer REFERENCES cookings (id) ON DELETE RESTRICT,
    write_off_id integer REFERENCES write_offs (id) ON DELETE RESTRICT,
    cost_at_use numeric CHECK (cost_at_use >= 0 AND cost_at_use < 'Infinity'::numeric),
    UNIQUE (batch_id, cooking_id),
    UNIQUE (batch_id, write_off_id),
    CHECK ((cooking_id IS NULL) <> (write_off_id IS NULL))
);

CREATE TABLE audit_log (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity text NOT NULL,
    row_id integer NOT NULL,
    action text NOT NULL CONSTRAINT valid_action CHECK (action IN ('INSERT', 'UPDATE', 'DELETE')),
    actor_id integer NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    changed_at timestamptz NOT NULL,
    old_data jsonb,
    new_data jsonb
);
