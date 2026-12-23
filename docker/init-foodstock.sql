\set ON_ERROR_STOP on
\ir /foodstock/database/install.sql
\ir /foodstock/migrations/001_auth_sessions.sql
\ir /foodstock/migrations/002_monthly_spending.sql
\ir /foodstock/migrations/003_write_off_product_snapshot.sql

\getenv app_password FOODSTOCK_APP_PASSWORD
ALTER ROLE foodstock_app PASSWORD :'app_password';
