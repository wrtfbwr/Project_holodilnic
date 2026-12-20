\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
BEGIN
    ASSERT NOT EXISTS (SELECT FROM balance_errors);
    ASSERT NOT EXISTS (
        SELECT FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND NOT convalidated
    );
    ASSERT NOT EXISTS (
        SELECT FROM pg_trigger AS trigger_info
        JOIN pg_class AS relation ON relation.oid = trigger_info.tgrelid
        WHERE relation.relnamespace = 'public'::regnamespace AND trigger_info.tgenabled = 'D'
    );
    ASSERT NOT EXISTS (
        SELECT FROM recipe_ingredients AS ingredient
        JOIN products AS product ON product.id = ingredient.product_id
        WHERE product.unit = 'шт' AND ingredient.qty <> trunc(ingredient.qty)
    );
    ASSERT NOT EXISTS (
        SELECT FROM recipes AS recipe
        WHERE NOT EXISTS (SELECT FROM recipe_ingredients WHERE recipe_id = recipe.id)
    );
    ASSERT NOT EXISTS (
        SELECT FROM stock_entries AS entry WHERE entry.removed_at IS NULL
          AND NOT EXISTS (SELECT FROM product_batches WHERE entry_id = entry.id AND removed_at IS NULL)
    );
    ASSERT NOT EXISTS (
        SELECT FROM cookings AS cooking
        WHERE NOT EXISTS (SELECT FROM batch_usage WHERE cooking_id = cooking.id)
    );
    ASSERT NOT EXISTS (
        SELECT FROM write_offs AS write_off
        WHERE NOT EXISTS (SELECT FROM batch_usage WHERE write_off_id = write_off.id)
    );
    ASSERT NOT EXISTS (
        SELECT FROM batch_usage AS usage
        JOIN product_batches AS batch ON batch.id = usage.batch_id
        WHERE usage.cost_at_use IS DISTINCT FROM usage.qty * batch.total_cost / batch.initial_qty
    );

    ASSERT (SELECT count(*) FROM write_off_reasons) = 4;
    ASSERT NOT EXISTS (SELECT FROM users WHERE btrim(login) = '');
    ASSERT NOT EXISTS (
        SELECT FROM audit_log WHERE entity = 'users' OR new_data ? 'password_hash' OR old_data ? 'password_hash'
    );
    ASSERT NOT EXISTS (SELECT FROM categories WHERE btrim(name) = '');
    ASSERT NOT EXISTS (SELECT FROM products WHERE name !~ '[^[:space:]]');
    ASSERT NOT has_table_privilege('foodstock_app', 'public.users', 'SELECT');
    ASSERT NOT has_table_privilege('foodstock_app', 'public.audit_log', 'SELECT,UPDATE,DELETE,INSERT');
    ASSERT NOT has_function_privilege(
        'foodstock_app', 'food.apply_usage(jsonb,int,int,text,boolean,jsonb)', 'EXECUTE'
    );
END;
$$;
ROLLBACK;
\echo INVARIANTS PASS
