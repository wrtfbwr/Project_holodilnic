\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL timezone = 'Europe/Moscow';
INSERT INTO users (login, password_hash, display_name) VALUES ('disposal_test', '!', 'Тест');
SELECT set_config('foodstock.actor_id', id::text, true) FROM users WHERE login = 'disposal_test';
SET LOCAL ROLE foodstock_app;

DO $$
DECLARE
    actor_id integer := current_setting('foodstock.actor_id')::integer;
    cheese_id integer;
    egg_id integer;
    reason_id_value integer;
    recipe_id_value integer;
    receipt integer;
    expired_items jsonb;
    fresh_items jsonb;
    result jsonb;
    write_off_id_value integer;
BEGIN
    SELECT id INTO STRICT cheese_id FROM products WHERE name = 'Сыр Гауда';
    SELECT id INTO STRICT egg_id FROM products WHERE name = 'Яйца';
    SELECT id INTO STRICT reason_id_value FROM write_off_reasons WHERE name = 'Истёк срок годности';
    INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Тест просрочки')
    RETURNING id INTO recipe_id_value;
    INSERT INTO recipe_ingredients VALUES (recipe_id_value, cheese_id, 200), (recipe_id_value, egg_id, 2);
    receipt := food.register_entry('purchase', jsonb_build_array(
        jsonb_build_object('product_id', cheese_id, 'qty', 200, 'total_cost', 300, 'expires_on', current_date - 1),
        jsonb_build_object('product_id', cheese_id, 'qty', 100, 'total_cost', 180, 'expires_on', current_date),
        jsonb_build_object('product_id', egg_id, 'qty', 2, 'total_cost', 24, 'expires_on', current_date - 1)
    ), now() - interval '4 days');
    SELECT jsonb_agg(jsonb_build_object('batch_id', batch_id, 'qty', remaining_qty, 'expected_remaining', remaining_qty))
    INTO expired_items FROM fridge_batches WHERE expired;
    SELECT jsonb_agg(to_jsonb(batch)) INTO fresh_items FROM food.allocate_batches(cheese_id, 100) AS batch;
    ASSERT jsonb_array_length(fresh_items) = 1;
    BEGIN
        PERFORM food.cook_recipe(actor_id, recipe_id_value, 1, expired_items);
        RAISE EXCEPTION 'Просрочка разрешена';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;

    BEGIN
        PERFORM food.write_off_many(actor_id, reason_id_value, expired_items || fresh_items);
        RAISE EXCEPTION 'Списана свежая партия';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;

    ASSERT (SELECT count(*) FROM fridge_batches WHERE expired) = 2;
    BEGIN
        PERFORM food.write_off_many(actor_id, reason_id_value, expired_items, repeat('а', 301));
        RAISE EXCEPTION 'Длинный комментарий';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;

    result := food.write_off_many(actor_id, reason_id_value, expired_items, repeat('а', 300));
    write_off_id_value := (result ->> 'write_off_id')::integer;
    ASSERT (SELECT loss FROM active_write_offs WHERE id = write_off_id_value) = 324;
    ASSERT NOT EXISTS (SELECT FROM fridge_batches WHERE expired);
    ASSERT (SELECT remaining_qty FROM fridge_batches WHERE product_id = cheese_id) = 100;
    BEGIN
        PERFORM food.cancel_write_off(actor_id + 1, write_off_id_value);
        RAISE EXCEPTION 'Чужая отмена';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    PERFORM food.cancel_write_off(actor_id, write_off_id_value);
    ASSERT NOT EXISTS (SELECT FROM active_write_offs WHERE id = write_off_id_value);
    ASSERT NOT EXISTS (SELECT FROM stock_movements WHERE write_off_id = write_off_id_value);
    ASSERT (SELECT count(*) FROM batch_usage WHERE write_off_id = write_off_id_value) = 2;
    ASSERT (SELECT count(*) FROM fridge_batches WHERE expired) = 2;
    BEGIN
        PERFORM food.cancel_write_off(actor_id, write_off_id_value);
        RAISE EXCEPTION 'Повтор отмены';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;

    ASSERT (SELECT sum(remaining_qty) FROM fridge_batches WHERE product_id = cheese_id) = 300;
END;
$$;

ROLLBACK;
\echo WRITE-OFFS PASS
