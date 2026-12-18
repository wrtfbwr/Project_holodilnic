CREATE TRIGGER init_balance
    BEFORE INSERT ON product_batches
    FOR EACH ROW EXECUTE FUNCTION init_batch();

CREATE TRIGGER consume_balance
    AFTER INSERT ON batch_usage
    FOR EACH ROW EXECUTE FUNCTION consume_batch();

CREATE TRIGGER usage_append_only
    BEFORE UPDATE OR DELETE ON batch_usage
    FOR EACH ROW EXECUTE FUNCTION prevent_usage_edit();

CREATE TRIGGER protect_unit
    BEFORE UPDATE OF unit ON public.products
    FOR EACH ROW EXECUTE FUNCTION food.guard_meaning();

CREATE TRIGGER protect_reason
    BEFORE UPDATE ON public.write_off_reasons
    FOR EACH ROW EXECUTE FUNCTION food.guard_meaning();

CREATE TRIGGER check_usage
    BEFORE INSERT ON public.batch_usage
    FOR EACH ROW EXECUTE FUNCTION food.guard_qty();

CREATE TRIGGER check_ingredient
    BEFORE INSERT OR UPDATE ON public.recipe_ingredients
    FOR EACH ROW EXECUTE FUNCTION food.guard_qty();

CREATE TRIGGER active_ingredient
    BEFORE INSERT OR UPDATE ON public.recipe_ingredients
    FOR EACH ROW EXECUTE FUNCTION food.active_ingredient();

CREATE TRIGGER recipe_owner
    BEFORE INSERT OR UPDATE ON recipes
    FOR EACH ROW
    WHEN (CURRENT_USER = 'foodstock_app')
    EXECUTE FUNCTION food.guard_recipe_author();

CREATE TRIGGER ingredient_owner
    BEFORE INSERT ON recipe_ingredients
    FOR EACH ROW
    WHEN (CURRENT_USER = 'foodstock_app')
    EXECUTE FUNCTION food.guard_recipe_author();

CREATE CONSTRAINT TRIGGER recipe_must_have_items
    AFTER INSERT OR UPDATE ON public.recipes DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION food.require_ingredient();

CREATE CONSTRAINT TRIGGER recipe_keep_items
    AFTER DELETE OR UPDATE OF recipe_id ON public.recipe_ingredients DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION food.require_ingredient();

CREATE TRIGGER stamp_cooking
    BEFORE INSERT ON cookings
    FOR EACH ROW EXECUTE FUNCTION food.stamp_cooking();

CREATE TRIGGER capture_cost
    BEFORE INSERT ON batch_usage
    FOR EACH ROW EXECUTE FUNCTION food.capture_cost();

CREATE TRIGGER reprice
    AFTER UPDATE OF total_cost, initial_qty ON product_batches
    FOR EACH ROW EXECUTE FUNCTION food.reprice();

CREATE TRIGGER validate_batch
    BEFORE INSERT OR UPDATE OF entry_id, initial_qty, product_id, total_cost, expires_on ON product_batches
    FOR EACH ROW EXECUTE FUNCTION food.check_batch();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.products
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.recipes
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.stock_entries
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.product_batches
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.recipe_ingredients
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.cookings
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.write_offs
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();

CREATE TRIGGER audit_row
    AFTER INSERT OR UPDATE OR DELETE ON public.batch_usage
    FOR EACH ROW EXECUTE FUNCTION food.audit_changes();
