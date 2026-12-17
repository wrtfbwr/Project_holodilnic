\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = public, pg_catalog;
\ir db/schema.sql
\ir db/seed.sql
COMMIT;
