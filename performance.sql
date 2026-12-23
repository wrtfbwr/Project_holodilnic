\set ON_ERROR_STOP on
ANALYZE;

CREATE TEMP TABLE timings (
    query_name text,
    stage text,
    time_ms numeric,
    shared_hits bigint,
    shared_reads bigint,
    plan jsonb
);

CREATE FUNCTION pg_temp.measure(stage_name text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    sample_product integer;
    sample_user integer;
    sample_entry integer;
    benchmark record;
    result jsonb;
BEGIN
    SELECT product_id INTO sample_product FROM product_batches
    WHERE remaining_qty > 0 AND removed_at IS NULL ORDER BY id LIMIT 1;
    SELECT user_id, id INTO sample_user, sample_entry
    FROM stock_entries ORDER BY received_at DESC, id DESC LIMIT 1;
    IF sample_product IS NULL OR sample_entry IS NULL THEN
        RAISE EXCEPTION 'Перед замерами загрузите тестовые данные из sample_data.sql';
    END IF;

    FOR benchmark IN SELECT * FROM (VALUES
        ('Партии продукта', format(
            'SELECT id, remaining_qty, expires_on FROM product_batches
             WHERE product_id = %s AND remaining_qty > 0 AND removed_at IS NULL
             ORDER BY expires_on, id LIMIT 20', sample_product)),
        ('Поступления участника', format(
            'SELECT id, received_at FROM stock_entries
             WHERE user_id = %s AND received_at >= now() - interval ''7 days''
             ORDER BY received_at DESC LIMIT 20', sample_user)),
        ('Партии поступления', format(
            'SELECT id, initial_qty, total_cost FROM product_batches WHERE entry_id = %s', sample_entry))
    ) AS queries(name, statement)
    LOOP
        EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' || benchmark.statement INTO result;
        INSERT INTO timings VALUES (
            benchmark.name, stage_name, (result -> 0 ->> 'Execution Time')::numeric,
            (result -> 0 -> 'Plan' ->> 'Shared Hit Blocks')::bigint,
            (result -> 0 -> 'Plan' ->> 'Shared Read Blocks')::bigint,
            result
        );
    END LOOP;
END;
$$;

BEGIN;
DROP INDEX public.batches_fefo, public.entries_by_user, public.batches_by_entry;
SELECT pg_temp.measure('before');
CREATE INDEX batches_fefo ON public.product_batches (product_id, expires_on, id) WHERE remaining_qty > 0;
CREATE INDEX entries_by_user ON public.stock_entries (user_id, received_at);
CREATE INDEX batches_by_entry ON public.product_batches (entry_id);
SELECT pg_temp.measure('after');
COMMIT;

SELECT query_name, stage, time_ms, shared_hits, shared_reads
FROM timings
ORDER BY query_name, stage DESC;

SELECT query_name, stage, jsonb_pretty(plan) AS plan
FROM timings
ORDER BY query_name, stage DESC;
