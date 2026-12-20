\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
DECLARE
    actor_id integer;
    cheese_id integer;
    reason_id_value integer;
    receipt integer;
    picked jsonb;
    result jsonb;
BEGIN
    INSERT INTO users (login, password_hash, display_name) VALUES ('stock_test', '!', 'Тест')
    RETURNING id INTO actor_id;
    PERFORM set_config('foodstock.actor_id', actor_id::text, true);
    SELECT id INTO STRICT cheese_id FROM products WHERE name = 'Сыр Гауда';
    SELECT id INTO STRICT reason_id_value FROM write_off_reasons WHERE NOT is_loss LIMIT 1;
    receipt := food.register_entry('purchase', jsonb_build_array(
        jsonb_build_object('product_id', cheese_id, 'qty', 100, 'total_cost', 180, 'expires_on', current_date + 10),
        jsonb_build_object('product_id', cheese_id, 'qty', 200, 'total_cost', 300, 'expires_on', current_date + 3)
    ));
    BEGIN
        PERFORM food.register_entry('purchase', jsonb_build_array(
            jsonb_build_object('product_id', cheese_id, 'qty', 100, 'total_cost', 100),
            jsonb_build_object('product_id', 2147483647, 'qty', 1, 'total_cost', 1)
        ));
        RAISE EXCEPTION 'Пакет с ошибкой принят';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;
    ASSERT (SELECT count(*) FROM stock_entries WHERE user_id = actor_id) = 1;
    ASSERT (SELECT count(*) FROM product_batches WHERE entry_id = receipt) = 2;
    SELECT jsonb_agg(to_jsonb(batch)) INTO picked FROM food.allocate_batches(cheese_id, 280) AS batch;
    result := food.write_off_many(actor_id, reason_id_value, picked);
    ASSERT (result ->> 'total_cost')::numeric = 444;
    ASSERT (SELECT array_agg(remaining_qty ORDER BY expires_on)
            FROM product_batches WHERE entry_id = receipt) = ARRAY[0, 20]::numeric[];
    BEGIN
        PERFORM food.write_off_many(actor_id, reason_id_value, picked);
        RAISE EXCEPTION 'Повторное списание прошло';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;
    ASSERT (SELECT count(*) FROM write_offs WHERE user_id = actor_id) = 1;
    ASSERT (SELECT sum(remaining_qty) FROM product_batches WHERE entry_id = receipt) = 20;
END;
$$;

ROLLBACK;
\echo STOCK PASS
