BEGIN;

CREATE FUNCTION food.lock_write_off_batches(items jsonb) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM public.product_batches
    WHERE id IN (SELECT batch_id FROM jsonb_to_recordset(items) AS item(batch_id integer))
    ORDER BY id
    FOR UPDATE;

    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(items) AS item(batch_id integer, expected_product_id integer)
        JOIN public.product_batches AS batch ON batch.id = item.batch_id
        WHERE item.expected_product_id IS NOT NULL AND batch.product_id <> item.expected_product_id
    ) THEN
        RAISE EXCEPTION 'Продукт в партии изменился, обновите выбор' USING ERRCODE = 'FS409';
    END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION food.lock_write_off_batches(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION food.write_off_many(
    actor_id integer, target_reason_id integer, items jsonb, note text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET timezone = 'Europe/Moscow'
AS $$
DECLARE
    reason_name text;
    required_ingredients jsonb;
    new_write_off_id integer;
    total_cost numeric;
BEGIN
    SELECT name INTO reason_name FROM public.write_off_reasons
    WHERE id = target_reason_id
    FOR SHARE;

    IF NOT FOUND OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR items = '[]'
       OR length(note) > 300 THEN
        RAISE EXCEPTION 'Проверьте причину, партии и комментарий' USING ERRCODE = 'FS422';
    END IF;

    PERFORM food.lock_write_off_batches(items);

    SELECT jsonb_object_agg(product_id, quantity) INTO required_ingredients
    FROM (
        SELECT batch.product_id, sum(data.qty) AS quantity
        FROM jsonb_to_recordset(items) AS data (batch_id integer, qty numeric)
        JOIN public.product_batches AS batch ON batch.id = data.batch_id
        GROUP BY batch.product_id
    ) AS totals;

    INSERT INTO public.write_offs (user_id, reason_id, comment)
    VALUES (actor_id, target_reason_id, note)
    RETURNING id INTO new_write_off_id;

    total_cost := food.apply_usage(
        items, NULL, new_write_off_id, reason_name,
        (SELECT is_loss FROM public.write_off_reasons WHERE id = target_reason_id),
        required_ingredients
    );
    RETURN jsonb_build_object(
        'write_off_id', new_write_off_id, 'total_cost', total_cost,
        'loss', (SELECT loss FROM public.active_write_offs WHERE id = new_write_off_id)
    );
END;
$$;

COMMIT;
