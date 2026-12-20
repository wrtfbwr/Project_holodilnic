\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL timezone = 'Europe/Moscow';

DO $$
DECLARE
    actor_id integer;
    product_id_value integer;
    batch_id_value integer;
    receipt integer;
    recipe_id_value integer;
    consumed integer;
    spoiled integer;
    event_id integer;
    plan jsonb;
BEGIN
    actor_id := food.create_user('report_test', '$argon2id$test', 'Тест');
    PERFORM set_config('foodstock.actor_id', actor_id::text, true);
    SELECT id INTO product_id_value FROM products WHERE name = 'Сыр Гауда';
    SELECT id INTO consumed FROM write_off_reasons WHERE NOT is_loss;
    SELECT id INTO spoiled FROM write_off_reasons WHERE name = 'Продукт испортился';

    receipt := food.register_entry('purchase', jsonb_build_array(jsonb_build_object(
        'product_id', product_id_value, 'qty', 100, 'total_cost', 20.25,
        'expires_on', current_date + 3
    )));
    SELECT id INTO batch_id_value FROM product_batches WHERE entry_id = receipt;

    INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Тестовый рецепт')
    RETURNING id INTO recipe_id_value;
    INSERT INTO recipe_ingredients VALUES (recipe_id_value, product_id_value, 25);
    SELECT jsonb_agg(to_jsonb(batch)) INTO plan FROM food.allocate_batches(product_id_value, 25) AS batch;
    PERFORM food.cook_recipe(actor_id, recipe_id_value, 1, plan);
    SELECT jsonb_agg(to_jsonb(batch)) INTO plan FROM food.allocate_batches(product_id_value, 5) AS batch;
    PERFORM food.write_off_many(actor_id, consumed, plan);
    SELECT jsonb_agg(to_jsonb(batch)) INTO plan FROM food.allocate_batches(product_id_value, 10) AS batch;
    event_id := (food.write_off_many(actor_id, spoiled, plan) ->> 'write_off_id')::integer;

    ASSERT (SELECT sum(spent) FROM spending_daily WHERE user_id = actor_id) = 20.25;
    ASSERT (SELECT sum(qty) FROM usage_daily WHERE user_id = actor_id AND NOT is_loss) = 30;
    ASSERT (SELECT round(sum(cost_at_use), 2) FROM batch_usage WHERE write_off_id = event_id) = 2.03;
    ASSERT (SELECT sum(qty) FROM usage_daily WHERE user_id = actor_id AND is_loss) = 10;
    REFRESH MATERIALIZED VIEW public.monthly_spending;
    ASSERT (SELECT sum(spent) FROM monthly_spending WHERE user_id = actor_id) = 20.25;

    PERFORM food.cancel_write_off(actor_id, event_id);
    ASSERT NOT EXISTS (SELECT FROM usage_daily WHERE user_id = actor_id AND is_loss);
    ASSERT (SELECT remaining_qty FROM product_batches WHERE id = batch_id_value) = 70;
END;
$$;
ROLLBACK;
\echo REPORTS PASS
