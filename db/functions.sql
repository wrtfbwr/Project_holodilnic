CREATE FUNCTION food.actor() RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    actor_id integer := nullif(current_setting('foodstock.actor_id', true), '')::integer;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = actor_id) THEN
        RAISE EXCEPTION 'Не задан действующий пользователь' USING ERRCODE = '42501';
    END IF;
    RETURN actor_id;
END;
$$;

CREATE FUNCTION food.create_user(new_login text, new_hash text, new_display_name text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    new_user_id integer;
BEGIN
    IF new_login IS NULL OR new_hash IS NULL OR new_hash NOT LIKE '$argon2id$%' THEN
        RAISE EXCEPTION 'Проверьте логин и хеш' USING ERRCODE = 'FS422';
    END IF;

    INSERT INTO public.users (login, password_hash, display_name)
    VALUES (btrim(new_login), new_hash, btrim(new_display_name))
    RETURNING id INTO new_user_id;

    RETURN new_user_id;
END;
$$;

CREATE FUNCTION food.login_record(requested_login text)
RETURNS TABLE (uid integer, digest text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT id, password_hash
    FROM public.users
    WHERE login = btrim(requested_login);
$$;

CREATE FUNCTION food.product_key(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog
AS $$
    SELECT lower(translate(
        btrim(value),
        'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
        'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'
    ));
$$;

CREATE FUNCTION food.check_qty(target_product_id integer, quantity numeric) RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    product_unit text;
BEGIN
    SELECT unit::text INTO product_unit
    FROM public.products
    WHERE id = target_product_id;

    IF NOT FOUND OR quantity IS NULL OR NOT (quantity > 0 AND quantity < 100000000000)
       OR quantity <> round(quantity, 3)
       OR (product_unit = 'шт' AND quantity <> trunc(quantity)) THEN
        RAISE EXCEPTION 'Проверьте продукт и количество. Для штук нужны целые числа'
            USING ERRCODE = 'FS422';
    END IF;
END;
$$;

CREATE FUNCTION init_batch() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.remaining_qty := NEW.initial_qty;
    RETURN NEW;
END;
$$;

CREATE FUNCTION consume_batch() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE product_batches
    SET remaining_qty = remaining_qty - NEW.qty
    WHERE id = NEW.batch_id AND remaining_qty >= NEW.qty;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Нет доступной партии с таким остатком: %', NEW.batch_id;
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION public.prevent_usage_edit() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1
       AND (to_jsonb(OLD) - 'cost_at_use') = (to_jsonb(NEW) - 'cost_at_use') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Расход исправляется отменой' USING ERRCODE = 'FS409';
END;
$$;

CREATE FUNCTION food.guard_meaning() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_TABLE_NAME = 'products' THEN
        IF NEW.unit <> OLD.unit AND (
            EXISTS (SELECT 1 FROM public.product_batches WHERE product_id = OLD.id)
            OR EXISTS (SELECT 1 FROM public.recipe_ingredients WHERE product_id = OLD.id)
        ) THEN
            RAISE EXCEPTION 'Единица уже используется' USING ERRCODE = 'FS409';
        END IF;
    ELSIF (NEW.is_loss, NEW.name) IS DISTINCT FROM (OLD.is_loss, OLD.name)
          AND EXISTS (SELECT 1 FROM public.write_offs WHERE reason_id = OLD.id) THEN
        RAISE EXCEPTION 'Использованную причину менять нельзя' USING ERRCODE = 'FS409';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION food.guard_qty() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF TG_TABLE_NAME = 'batch_usage' THEN
        PERFORM food.check_qty(
            (SELECT product_id FROM public.product_batches WHERE id = NEW.batch_id),
            NEW.qty
        );
    ELSE
        PERFORM food.check_qty(NEW.product_id, NEW.qty);
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION food.active_ingredient() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM public.products
    WHERE id = NEW.product_id AND is_active
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Для нового рецепта нужен активный продукт' USING ERRCODE = 'FS422';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION food.guard_recipe_author() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    actor_id integer := nullif(current_setting('foodstock.actor_id', true), '')::integer;
BEGIN
    IF TG_TABLE_NAME = 'recipes' THEN
        IF actor_id IS NULL OR NEW.author_id IS DISTINCT FROM actor_id
           OR (TG_OP = 'UPDATE' AND OLD.author_id IS DISTINCT FROM actor_id) THEN
            RAISE EXCEPTION 'Требуется автор рецепта' USING ERRCODE = '42501';
        END IF;
    ELSE
        PERFORM 1 FROM public.recipes
        WHERE id = NEW.recipe_id AND author_id = actor_id AND is_active;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Чужой или архивный рецепт' USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION food.require_ingredient() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    target_recipe_id integer;
BEGIN
    IF TG_TABLE_NAME = 'recipes' THEN
        target_recipe_id := NEW.id;
    ELSE
        target_recipe_id := OLD.recipe_id;
    END IF;

    PERFORM 1 FROM public.recipes WHERE id = target_recipe_id FOR NO KEY UPDATE;
    IF FOUND AND NOT EXISTS (
        SELECT 1 FROM public.recipe_ingredients WHERE recipe_id = target_recipe_id
    ) THEN
        RAISE EXCEPTION 'Рецепт % должен содержать хотя бы один ингредиент', target_recipe_id
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE FUNCTION food.stamp_cooking() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.cooked_at := statement_timestamp();
    RETURN NEW;
END;
$$;

CREATE FUNCTION food.capture_cost() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    SELECT NEW.qty * batch.total_cost / batch.initial_qty INTO STRICT NEW.cost_at_use
    FROM public.product_batches AS batch
    WHERE batch.id = NEW.batch_id
    FOR UPDATE;

    RETURN NEW;
END;
$$;

CREATE FUNCTION food.audit_changes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    actor_id integer := food.actor();
    before_row jsonb := to_jsonb(OLD);
    after_row jsonb := to_jsonb(NEW);
    changed_row jsonb := coalesce(after_row, before_row);
BEGIN
    IF TG_OP = 'INSERT' AND TG_TABLE_NAME IN ('stock_entries', 'write_offs', 'cookings')
       AND (changed_row ->> 'user_id')::integer IS DISTINCT FROM actor_id THEN
        RAISE EXCEPTION 'Чужой пользователь' USING ERRCODE = '42501';
    END IF;

    IF before_row IS DISTINCT FROM after_row THEN
        INSERT INTO public.audit_log (
            entity, row_id, action, actor_id, changed_at, old_data, new_data
        )
        VALUES (
            TG_TABLE_NAME, coalesce(changed_row ->> 'id', changed_row ->> 'recipe_id')::integer,
            TG_OP, actor_id, clock_timestamp(), before_row, after_row
        );
    END IF;
    RETURN NULL;
END;
$$;

CREATE FUNCTION food.reprice() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    UPDATE public.batch_usage
    SET cost_at_use = qty * NEW.total_cost / NEW.initial_qty
    WHERE batch_id = NEW.id
      AND cost_at_use IS DISTINCT FROM qty * NEW.total_cost / NEW.initial_qty;
    RETURN NULL;
END;
$$;

CREATE FUNCTION food.check_batch() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
SET timezone = 'Europe/Moscow'
AS $$
DECLARE
    entry public.stock_entries%ROWTYPE;
BEGIN
    SELECT * INTO STRICT entry FROM public.stock_entries WHERE id = NEW.entry_id;
    PERFORM food.check_qty(NEW.product_id, NEW.initial_qty);

    IF entry.removed_at IS NOT NULL
       OR (entry.entry_type = 'purchase' AND NEW.total_cost IS NULL)
       OR (entry.entry_type = 'gift' AND NEW.total_cost IS DISTINCT FROM 0)
       OR NOT isfinite(NEW.expires_on)
       OR (entry.entry_type = 'purchase' AND NEW.expires_on < entry.received_at::date) THEN
        RAISE EXCEPTION 'Проверьте стоимость и срок' USING ERRCODE = 'FS422';
    END IF;
    RETURN NEW;
END;
$$;
