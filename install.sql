\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = public, pg_catalog;
\ir db/schema.sql
\ir db/batch_comment.sql
\ir db/functions.sql
\ir db/indexes.sql
\ir db/seed.sql
\ir db/triggers.sql
\ir db/views.sql
\ir db/permissions.sql
COMMIT;
