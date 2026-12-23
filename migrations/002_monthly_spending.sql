BEGIN;

CREATE FUNCTION food.refresh_monthly_spending() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY public.monthly_spending;
END;
$$;

REVOKE EXECUTE ON FUNCTION food.refresh_monthly_spending() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION food.refresh_monthly_spending() TO foodstock_app;

COMMIT;
