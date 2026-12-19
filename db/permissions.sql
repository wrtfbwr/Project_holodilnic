DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'foodstock_app') THEN
        CREATE ROLE foodstock_app LOGIN;
    END IF;
END;
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA food FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA food FROM PUBLIC;

GRANT USAGE ON SCHEMA public, food TO foodstock_app;
GRANT SELECT ON
    public.categories, public.products, public.recipes, public.recipe_ingredients,
    public.stock_entries, public.product_batches, public.cookings, public.write_offs,
    public.write_off_reasons, public.batch_usage, public.stock_movements,
    public.fridge_batches, public.active_write_offs, public.cooking_costs,
    public.spending_daily, public.usage_daily, public.household_members,
    public.monthly_spending, food.version
TO foodstock_app;

GRANT INSERT (name, category_id, unit) ON public.products TO foodstock_app;
GRANT INSERT (author_id, name, base_portions, instructions, category, cooking_time_minutes),
    UPDATE (name, base_portions, instructions, category, cooking_time_minutes, is_active)
ON public.recipes TO foodstock_app;
GRANT INSERT (recipe_id, product_id, qty) ON public.recipe_ingredients TO foodstock_app;

GRANT EXECUTE ON FUNCTION
    food.create_user(text, text, text),
    food.login_record(text),
    food.product_key(text),
    food.check_qty(integer, numeric),
    food.register_entry(entry_type, jsonb, timestamptz),
    food.edit_batch(integer, integer, numeric, numeric, date, text),
    food.remove_entry(integer, integer),
    food.allocate_batches(integer, numeric),
    food.recipe_needs(integer, integer),
    food.preview_recipe(integer, integer),
    food.replace_ingredients(integer, jsonb),
    food.cook_recipe(integer, integer, integer, jsonb),
    food.write_off_many(integer, integer, jsonb, text),
    food.cancel_cooking(integer, integer),
    food.cancel_write_off(integer, integer)
TO foodstock_app;
