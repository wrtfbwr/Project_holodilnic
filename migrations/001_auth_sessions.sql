BEGIN;

CREATE TABLE food.auth_sessions (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
    user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX auth_sessions_user_id_idx ON food.auth_sessions (user_id);

GRANT SELECT, INSERT, DELETE ON food.auth_sessions TO foodstock_app;

COMMIT;
