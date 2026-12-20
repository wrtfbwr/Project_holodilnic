\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL timezone = 'Europe/Moscow';
SET LOCAL ROLE foodstock_app;

DO $$
DECLARE
    actor_id integer;
    recipe record;
    servings integer;
    plan jsonb;
    purchase_items jsonb;
    result jsonb;
    checks integer := 0;
BEGIN
    actor_id := food.create_user('all_recipes_test', '$argon2id$test', 'Тест');
    PERFORM set_config('foodstock.actor_id', actor_id::text, true);

    FOR recipe IN SELECT id, name FROM recipes WHERE author_id IS NULL ORDER BY id LOOP
        FOR servings IN 1..3 LOOP
            SELECT jsonb_agg(jsonb_build_object(
                'product_id', product_id, 'qty', qty, 'total_cost', 10,
                'expires_on', current_date + 3
            )) INTO purchase_items
            FROM food.recipe_needs(recipe.id, servings);

            PERFORM food.register_entry('purchase', purchase_items);

            SELECT jsonb_agg(item) INTO plan
            FROM food.preview_recipe(recipe.id, servings) AS preview
            CROSS JOIN LATERAL jsonb_array_elements(preview.items) AS item;

            result := food.cook_recipe(actor_id, recipe.id, servings, plan);
            ASSERT (result ->> 'total_cost')::numeric = jsonb_array_length(purchase_items) * 10, recipe.name;
            ASSERT NOT EXISTS (SELECT FROM fridge_batches), recipe.name;
            checks := checks + 1;
        END LOOP;
    END LOOP;
    ASSERT checks = 90;
END;
$$;

RESET ROLE;
DO $$
BEGIN
    ASSERT NOT EXISTS (SELECT FROM balance_errors);
END;
$$;
ROLLBACK;
\echo CATALOG PASS (30 recipes x 3 portions)
