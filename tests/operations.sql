\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL timezone = 'Europe/Moscow';
SET LOCAL ROLE foodstock_app;

DO $$
DECLARE
    actor_id integer;
    other_id integer;
    cheese_id integer;
    entry_id_value integer;
    batch_id_value integer;
    cooking_id_value integer;
    recipe_id_value integer;
    reason_id_value integer;
    initial_plan jsonb;
    purchase_plan jsonb;
    result jsonb;
BEGIN
    actor_id := food.create_user('operations_test', '$argon2id$test', 'Тест');
    other_id := food.create_user('other_test', '$argon2id$test', 'Другой');
    ASSERT (SELECT uid FROM food.login_record('operations_test')) = actor_id;
    ASSERT NOT EXISTS (SELECT FROM food.login_record('unknown_user'));
    PERFORM set_config('foodstock.actor_id', actor_id::text, true);
    SELECT id INTO STRICT cheese_id FROM products WHERE name = 'Сыр Гауда';
    SELECT id INTO STRICT reason_id_value FROM write_off_reasons WHERE NOT is_loss LIMIT 1;
    INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Тест готовки с проверками')
    RETURNING id INTO recipe_id_value;
    INSERT INTO recipe_ingredients VALUES (recipe_id_value, cheese_id, 10);
    ASSERT (SELECT count(*) FROM categories) = 27 AND (SELECT count(*) FROM products) = 192;
    BEGIN
        UPDATE categories SET name = 'x';
        RAISE EXCEPTION 'Категории доступны';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        DELETE FROM write_off_reasons;
        RAISE EXCEPTION 'Причины доступны';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        UPDATE product_batches SET remaining_qty = 1;
        RAISE EXCEPTION 'Остатки доступны';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        UPDATE batch_usage SET qty = 1;
        RAISE EXCEPTION 'Расход доступен';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        DELETE FROM audit_log;
        RAISE EXCEPTION 'Аудит изменяем';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        PERFORM password_hash FROM users;
        RAISE EXCEPTION 'Открыты хеши';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        PERFORM food.register_entry('purchase', jsonb_build_array(jsonb_build_object('product_id', cheese_id, 'qty', 10)));
        RAISE EXCEPTION 'Цена обязательна';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;

    entry_id_value := food.register_entry('initial', jsonb_build_array(jsonb_build_object('product_id', cheese_id, 'qty', 30)));
    SELECT id INTO STRICT batch_id_value FROM product_batches WHERE entry_id = entry_id_value;
    SELECT jsonb_agg(to_jsonb(batch)) INTO initial_plan FROM food.allocate_batches(cheese_id, 10) AS batch;
    BEGIN
        PERFORM food.cook_recipe(actor_id, recipe_id_value, 1, initial_plan);
        RAISE EXCEPTION 'Нет подтверждения';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;

    initial_plan := jsonb_build_array((initial_plan -> 0) || '{"confirm_unknown":true}'::jsonb);
    result := food.cook_recipe(actor_id, recipe_id_value, 1, initial_plan);
    cooking_id_value := (result ->> 'cooking_id')::integer;
    ASSERT (SELECT total_cost IS NULL AND unknown_lines = 1 FROM cooking_costs WHERE cooking_id = cooking_id_value);
    BEGIN
        PERFORM food.cancel_cooking(other_id, cooking_id_value);
        RAISE EXCEPTION 'Чужая отмена';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    PERFORM food.cancel_cooking(actor_id, cooking_id_value);
    BEGIN
        PERFORM food.cancel_cooking(actor_id, cooking_id_value);
        RAISE EXCEPTION 'Повтор отмены';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;

    ASSERT (SELECT remaining_qty FROM product_batches WHERE id = batch_id_value) = 30;
    PERFORM food.remove_entry(entry_id_value);
    BEGIN
        PERFORM food.cook_recipe(actor_id, recipe_id_value, 1, initial_plan);
        RAISE EXCEPTION 'Партия удалена';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;

    entry_id_value := food.register_entry('gift', jsonb_build_array(jsonb_build_object('product_id', cheese_id, 'qty', 20)));
    ASSERT (SELECT total_cost FROM product_batches WHERE entry_id = entry_id_value) = 0;
    entry_id_value := food.register_entry('purchase', jsonb_build_array(
        jsonb_build_object('product_id', cheese_id, 'qty', 200, 'total_cost', 300, 'expires_on', current_date + 2)
    ));
    SELECT id INTO STRICT batch_id_value FROM product_batches WHERE entry_id = entry_id_value;
    SELECT jsonb_agg(to_jsonb(batch)) INTO purchase_plan FROM food.allocate_batches(cheese_id, 100) AS batch;
    ASSERT (purchase_plan -> 0 ->> 'batch_id')::integer = batch_id_value;
    PERFORM food.replace_ingredients(recipe_id_value, jsonb_build_array(jsonb_build_object('product_id', cheese_id, 'qty', 100)));
    result := food.cook_recipe(actor_id, recipe_id_value, 1, purchase_plan);
    cooking_id_value := (result ->> 'cooking_id')::integer;
    BEGIN
        PERFORM food.remove_entry(entry_id_value);
        RAISE EXCEPTION 'Удалено использованное';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;

    BEGIN
        PERFORM food.edit_batch(batch_id_value, cheese_id, 50, 400, NULL, NULL);
        RAISE EXCEPTION 'Недопустимый остаток';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;

    PERFORM set_config('foodstock.actor_id', other_id::text, true);
    BEGIN
        PERFORM food.edit_batch(batch_id_value, cheese_id, 200, 400, NULL, NULL);
        RAISE EXCEPTION 'Чужое изменение';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    PERFORM set_config('foodstock.actor_id', actor_id::text, true);
    PERFORM food.edit_batch(batch_id_value, cheese_id, 200, 400, current_date + 1, NULL);
    ASSERT (SELECT total_cost FROM cooking_costs WHERE cooking_id = cooking_id_value) = 200;
    ASSERT (SELECT sum(spent) FROM spending_daily WHERE user_id = actor_id) = 400;
    ASSERT (SELECT sum(known_cost) FROM usage_daily WHERE user_id = actor_id) = 200;
    ASSERT (SELECT remaining_qty FROM product_batches WHERE id = batch_id_value) = 100;
    PERFORM food.cancel_cooking(actor_id, cooking_id_value);
    ASSERT NOT EXISTS (SELECT FROM usage_daily WHERE user_id = actor_id);
    INSERT INTO recipes (author_id, name, base_portions) VALUES (actor_id, 'Тест правки', 2)
    RETURNING id INTO recipe_id_value;
    PERFORM food.replace_ingredients(recipe_id_value, jsonb_build_array(jsonb_build_object('product_id', cheese_id, 'qty', 25)));
    PERFORM food.replace_ingredients(recipe_id_value, jsonb_build_array(
        jsonb_build_object('product_id', (SELECT id FROM products WHERE name = 'Яйца'), 'qty', 3)
    ));
    ASSERT (SELECT qty FROM food.recipe_needs(recipe_id_value, 1)) = 2;
    SET CONSTRAINTS ALL IMMEDIATE;
END;
$$;
RESET ROLE;
DO $$
BEGIN
    ASSERT NOT EXISTS (SELECT FROM balance_errors);
    ASSERT EXISTS (SELECT FROM audit_log WHERE entity = 'batch_usage' AND old_data ->> 'cost_at_use' IS NOT NULL AND action = 'UPDATE');
    ASSERT NOT EXISTS (SELECT FROM audit_log WHERE new_data ? 'password_hash');
    ASSERT (SELECT count(*) FROM pg_tables WHERE schemaname = 'public') = 12;
END;
$$;

ROLLBACK;
\echo OPERATIONS PASS
