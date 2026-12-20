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
    suffix text := gen_random_uuid()::text;
    first_position integer;
    received timestamptz;
    product_ids integer[];
    lines jsonb;
    spoiled integer;
    recipe_id_value integer;
    available boolean;
BEGIN
    IF batch_count < 1 THEN
        RAISE EXCEPTION 'Количество партий должно быть положительным';
    END IF;

    INSERT INTO public.users (login, password_hash, display_name)
    VALUES ('sample_' || suffix, '!', 'Тестовый пользователь')
    RETURNING id INTO sample_user;
    PERFORM set_config('foodstock.actor_id', sample_user::text, true);

    SELECT array_agg(id ORDER BY id) INTO product_ids
    FROM public.products WHERE is_active;

    FOR first_position IN SELECT generate_series(1, batch_count, 20) LOOP
        received := now() - ((first_position / 20) % 180) * interval '1 day';

        SELECT jsonb_agg(jsonb_build_object(
            'product_id', product.id,
            'qty', CASE WHEN product.unit = 'шт' THEN 2 + position % 8 ELSE 200 + (position % 9) * 100 END,
            'total_cost', 30 + (position % 100) * 5,
            'expires_on', CASE WHEN position % 17 = 0 THEN NULL ELSE received::date + 7 + position % 14 END
        ) ORDER BY position)
        INTO lines
        FROM generate_series(first_position, least(first_position + 19, batch_count)) AS position
        JOIN public.products AS product ON product.id = product_ids[1 + (position - 1) % cardinality(product_ids)];

        PERFORM food.register_entry('purchase', lines, received);
    END LOOP;

    SELECT id INTO spoiled FROM public.write_off_reasons WHERE name = 'Продукт испортился';

    FOR lines IN
        SELECT jsonb_agg(jsonb_build_object(
            'batch_id', id, 'qty', qty, 'expected_remaining', remaining_qty
        ) ORDER BY id)
        FROM (
            SELECT batch.id, batch.remaining_qty,
                   CASE WHEN product.unit = 'шт' THEN 1 ELSE 50 END AS qty,
                   row_number() OVER (ORDER BY batch.id) AS position
            FROM public.product_batches AS batch
            JOIN public.stock_entries AS entry ON entry.id = batch.entry_id
            JOIN public.products AS product ON product.id = batch.product_id
            WHERE entry.user_id = sample_user AND batch.id % 20 = 0
        ) AS selected
        GROUP BY (position - 1) / 20
    LOOP
        PERFORM food.write_off_many(sample_user, spoiled, lines, 'Тестовое списание');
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
            PERFORM food.cook_recipe(sample_user, recipe_id_value, 1, lines);
        END IF;
    END LOOP;
END;
$$;

REFRESH MATERIALIZED VIEW public.monthly_spending;
COMMIT;
ANALYZE;
