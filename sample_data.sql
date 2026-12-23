\set ON_ERROR_STOP on
\if :{?batch_count}
\else
    \set batch_count 1000
\endif

BEGIN;
SET LOCAL timezone = 'Europe/Moscow';
SELECT set_config('foodstock.sample_count', :'batch_count', true);

DO $$
DECLARE
    batch_count integer := current_setting('foodstock.sample_count')::integer;
    sample_user integer;
    sample_users integer[] := '{}';
    member_number integer;
    suffix text := gen_random_uuid()::text;
    first_position integer;
    entry_number integer;
    kind entry_type;
    received timestamptz;
    product_ids integer[];
    lines jsonb;
    expired_reason integer;
    consumed_reason integer;
    write_off record;
    recipe_id_value integer;
    available boolean;
BEGIN
    IF batch_count < 1 THEN
        RAISE EXCEPTION 'Количество партий должно быть положительным';
    END IF;

    FOR member_number IN 1..3 LOOP
        INSERT INTO public.users (login, password_hash, display_name)
        VALUES ('sample_' || suffix || '_' || member_number, '!', 'Тестовый участник ' || member_number)
        RETURNING id INTO sample_user;
        sample_users := array_append(sample_users, sample_user);
    END LOOP;

    SELECT array_agg(id ORDER BY id) INTO product_ids
    FROM public.products WHERE is_active;

    FOR first_position IN SELECT generate_series(1, batch_count, 20) LOOP
        entry_number := (first_position - 1) / 20;
        sample_user := sample_users[1 + entry_number % cardinality(sample_users)];
        kind := CASE WHEN entry_number % 10 = 9 THEN 'initial'::entry_type ELSE 'purchase' END;
        received := now() - (entry_number % 180) * interval '1 day';
        PERFORM set_config('foodstock.actor_id', sample_user::text, true);

        SELECT jsonb_agg(jsonb_build_object(
            'product_id', product.id,
            'qty', CASE WHEN product.unit = 'шт' THEN 2 + position % 8 ELSE 200 + (position % 9) * 100 END,
            'total_cost', CASE WHEN kind = 'purchase' THEN 30 + (position % 100) * 5 END,
            'expires_on', CASE WHEN position % 17 = 0 THEN NULL ELSE received::date + 7 + position % 14 END
        ) ORDER BY position)
        INTO lines
        FROM generate_series(first_position, least(first_position + 19, batch_count)) AS position
        JOIN public.products AS product ON product.id = product_ids[1 + (position - 1) % cardinality(product_ids)];

        PERFORM food.register_entry(kind, lines, received);
    END LOOP;

    SELECT id INTO STRICT expired_reason FROM public.write_off_reasons WHERE name = 'Истёк срок годности';
    SELECT id INTO STRICT consumed_reason FROM public.write_off_reasons WHERE name = 'Употреблён отдельно';

    FOR write_off IN
        WITH selected AS (
            SELECT entry.user_id, batch.id AS batch_id, batch.product_id, batch.remaining_qty,
                   CASE WHEN batch.expires_on < current_date THEN expired_reason ELSE consumed_reason END AS reason_id,
                   CASE WHEN product.unit = 'шт' THEN 1 ELSE 50 END AS qty
            FROM public.product_batches AS batch
            JOIN public.stock_entries AS entry ON entry.id = batch.entry_id
            JOIN public.products AS product ON product.id = batch.product_id
            WHERE entry.user_id = ANY (sample_users) AND batch.id % 20 = 0
        ), numbered AS (
            SELECT *, row_number() OVER (PARTITION BY user_id, reason_id ORDER BY batch_id) AS position
            FROM selected
        )
        SELECT user_id, reason_id, jsonb_agg(jsonb_build_object(
            'batch_id', batch_id, 'expected_product_id', product_id,
            'qty', qty, 'expected_remaining', remaining_qty, 'confirm_unknown', true
        ) ORDER BY batch_id) AS items
        FROM numbered
        GROUP BY user_id, reason_id, (position - 1) / 20
    LOOP
        PERFORM set_config('foodstock.actor_id', write_off.user_id::text, true);
        PERFORM food.write_off_many(write_off.user_id, write_off.reason_id, write_off.items);
    END LOOP;

    FOR recipe_id_value IN
        SELECT id FROM public.recipes WHERE is_active ORDER BY id LIMIT 10
    LOOP
        SELECT bool_and(preview.missing = 0),
               jsonb_agg(item.value || jsonb_build_object('confirm_unknown', true))
                   FILTER (WHERE item.value IS NOT NULL)
        INTO available, lines
        FROM food.preview_recipe(recipe_id_value, 1) AS preview
        LEFT JOIN LATERAL jsonb_array_elements(preview.items) AS item(value) ON true;

        IF available AND lines IS NOT NULL THEN
            sample_user := sample_users[1 + (recipe_id_value - 1) % cardinality(sample_users)];
            PERFORM set_config('foodstock.actor_id', sample_user::text, true);
            PERFORM food.cook_recipe(sample_user, recipe_id_value, 1, lines);
        END IF;
    END LOOP;
END;
$$;

REFRESH MATERIALIZED VIEW public.monthly_spending;
COMMIT;
ANALYZE;
