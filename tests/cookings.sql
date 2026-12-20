\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

INSERT INTO users (login, password_hash, display_name) VALUES ('cook_test', '!', 'Тест');
SELECT set_config('foodstock.actor_id', id::text, true) FROM users WHERE login = 'cook_test';
SET LOCAL ROLE foodstock_app;

DO $$
DECLARE
    actor_id integer := current_setting('foodstock.actor_id')::integer;
    cheese_id integer;
    recipe_id_value integer;
    large_recipe_id integer;
    plan jsonb;
    result jsonb;
    cooking_id_value integer;
BEGIN
    SELECT id INTO STRICT cheese_id FROM products WHERE name = 'Сыр Гауда';

    INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Тест готовки')
    RETURNING id INTO recipe_id_value;
    INSERT INTO recipe_ingredients VALUES (recipe_id_value, cheese_id, 20);

    INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Тест двух порций')
    RETURNING id INTO large_recipe_id;
    INSERT INTO recipe_ingredients VALUES (large_recipe_id, cheese_id, 140);

    PERFORM food.register_entry('purchase', jsonb_build_array(
        jsonb_build_object('product_id', cheese_id, 'qty', 100, 'total_cost', 180, 'expires_on', current_date + 10),
        jsonb_build_object('product_id', cheese_id, 'qty', 200, 'total_cost', 300, 'expires_on', current_date + 3)
    ));
    SELECT jsonb_agg(to_jsonb(batch)) INTO plan FROM food.allocate_batches(cheese_id, 280) AS batch;

    result := food.cook_recipe(actor_id, large_recipe_id, 2, plan);
    cooking_id_value := (result ->> 'cooking_id')::integer;
    ASSERT (SELECT recipe_id = large_recipe_id AND total_cost = 444
                   AND per_portion = 222 AND cooked_at = statement_timestamp()
            FROM cooking_costs WHERE cooking_id = cooking_id_value);
    ASSERT (SELECT count(*) FROM batch_usage WHERE cooking_id = cooking_id_value) = 2;

    BEGIN
        PERFORM food.cook_recipe(actor_id, large_recipe_id, 2, plan);
        RAISE EXCEPTION 'Повтор разрешён';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;

    BEGIN
        PERFORM food.cook_recipe(actor_id, recipe_id_value, 1, '[]');
        RAISE EXCEPTION 'Нет продуктов';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;

    SELECT jsonb_agg(to_jsonb(batch)) INTO plan FROM food.allocate_batches(cheese_id, 20) AS batch;
    result := food.cook_recipe(actor_id, recipe_id_value, 1, plan);
    ASSERT (SELECT recipe_id = recipe_id_value AND total_cost = 36
            FROM cooking_costs WHERE cooking_id = (result ->> 'cooking_id')::integer);
    ASSERT (SELECT count(*) FROM cookings WHERE user_id = actor_id) = 2;
END;
$$;

RESET ROLE;
UPDATE product_batches
SET total_cost = 1
WHERE entry_id IN (
    SELECT id FROM stock_entries WHERE user_id = current_setting('foodstock.actor_id')::integer
);

DO $$
BEGIN
    ASSERT (SELECT sum(total_cost) FROM cooking_costs
            WHERE user_id = current_setting('foodstock.actor_id')::integer) = 2;
END;
$$;
ROLLBACK;
\echo COOKINGS PASS
