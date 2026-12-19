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

CREATE FUNCTION food.register_entry(kind entry_type, items jsonb, received_time timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET timezone = 'Europe/Moscow'
AS $$
DECLARE
    new_entry_id integer;
    item record;
BEGIN
    IF kind IS NULL OR jsonb_typeof(items) IS DISTINCT FROM 'array' OR items = '[]'
       OR received_time IS NULL OR received_time > clock_timestamp() OR NOT isfinite(received_time) THEN
        RAISE EXCEPTION 'Проверьте поступление' USING ERRCODE = 'FS422';
    END IF;

    INSERT INTO public.stock_entries (user_id, entry_type, received_at)
    VALUES (food.actor(), kind, received_time)
    RETURNING id INTO new_entry_id;

    FOR item IN
        SELECT * FROM jsonb_to_recordset(items) AS data (
            product_id integer, qty numeric, total_cost numeric, expires_on date, comment text
        )
        ORDER BY product_id
    LOOP
        PERFORM 1 FROM public.products
        WHERE id = item.product_id AND is_active
        FOR SHARE;

        IF NOT FOUND OR item.total_cost <> round(item.total_cost, 2) THEN
            RAISE EXCEPTION 'Проверьте продукт и стоимость' USING ERRCODE = 'FS422';
        END IF;
        PERFORM food.check_qty(item.product_id, item.qty);

        INSERT INTO public.product_batches (
            entry_id, product_id, initial_qty, total_cost, expires_on, comment
        )
        VALUES (
            new_entry_id, item.product_id, item.qty,
            CASE WHEN kind = 'gift' THEN coalesce(item.total_cost, 0) ELSE item.total_cost END,
            item.expires_on, nullif(btrim(item.comment), '')
        );
    END LOOP;
    RETURN new_entry_id;
END;
$$;

CREATE FUNCTION food.edit_batch(
    target_batch_id integer, new_product_id integer, new_quantity numeric,
    new_price numeric, new_expiry date, new_comment text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    batch public.product_batches%ROWTYPE;
    used_quantity numeric;
BEGIN
    SELECT stored_batch.* INTO batch
    FROM public.product_batches AS stored_batch
    JOIN public.stock_entries AS entry ON entry.id = stored_batch.entry_id
    WHERE stored_batch.id = target_batch_id AND entry.user_id = food.actor()
      AND stored_batch.removed_at IS NULL
    FOR UPDATE OF stored_batch;

    IF NOT FOUND THEN
        RAISE insufficient_privilege;
    END IF;

    used_quantity := batch.initial_qty - batch.remaining_qty;
    PERFORM food.check_qty(new_product_id, new_quantity);

    IF new_quantity < used_quantity OR new_price <> round(new_price, 2)
       OR (new_product_id <> batch.product_id AND (
           EXISTS (SELECT 1 FROM public.batch_usage WHERE batch_id = target_batch_id)
           OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = new_product_id AND is_active)
       )) THEN
        RAISE EXCEPTION 'Невозможно исправить партию' USING ERRCODE = 'FS409';
    END IF;

    UPDATE public.product_batches
    SET product_id = new_product_id,
        initial_qty = new_quantity,
        remaining_qty = new_quantity - used_quantity,
        total_cost = new_price,
        expires_on = new_expiry,
        comment = new_comment
    WHERE id = target_batch_id;
END;
$$;

CREATE FUNCTION food.remove_entry(target_entry_id integer, target_batch_id integer DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    PERFORM 1 FROM public.stock_entries
    WHERE id = target_entry_id AND user_id = food.actor() AND removed_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE insufficient_privilege;
    END IF;

    PERFORM 1 FROM public.product_batches
    WHERE entry_id = target_entry_id AND removed_at IS NULL
      AND (target_batch_id IS NULL OR id = target_batch_id)
    ORDER BY id
    FOR UPDATE;

    IF NOT FOUND OR EXISTS (
        SELECT 1 FROM public.product_batches
        WHERE entry_id = target_entry_id AND removed_at IS NULL
          AND (target_batch_id IS NULL OR id = target_batch_id)
          AND initial_qty <> remaining_qty
    ) THEN
        RAISE EXCEPTION 'Партия недоступна или использована' USING ERRCODE = 'FS409';
    END IF;

    UPDATE public.product_batches
    SET removed_at = now()
    WHERE entry_id = target_entry_id AND removed_at IS NULL
      AND (target_batch_id IS NULL OR id = target_batch_id);

    IF NOT EXISTS (
        SELECT 1 FROM public.product_batches
        WHERE entry_id = target_entry_id AND removed_at IS NULL
    ) THEN
        UPDATE public.stock_entries SET removed_at = now() WHERE id = target_entry_id;
    END IF;
END;
$$;

CREATE FUNCTION food.allocate_batches(target_product_id integer, needed_quantity numeric)
RETURNS TABLE (
    batch_id integer, qty numeric, expected_remaining numeric, expires_on date, cost numeric
)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp
SET timezone = 'Europe/Moscow'
AS $$
DECLARE
    batch record;
    missing_quantity numeric := needed_quantity;
BEGIN
    PERFORM food.check_qty(target_product_id, needed_quantity);

    FOR batch IN
        SELECT stored_batch.*
        FROM public.product_batches AS stored_batch
        JOIN public.stock_entries AS entry ON entry.id = stored_batch.entry_id
        WHERE stored_batch.product_id = target_product_id AND stored_batch.remaining_qty > 0
          AND stored_batch.removed_at IS NULL
          AND (stored_batch.expires_on >= current_date OR stored_batch.expires_on IS NULL)
        ORDER BY stored_batch.expires_on, entry.received_at, stored_batch.id
    LOOP
        batch_id := batch.id;
        qty := least(missing_quantity, batch.remaining_qty);
        expected_remaining := batch.remaining_qty;
        expires_on := batch.expires_on;
        cost := qty * batch.total_cost / batch.initial_qty;
        RETURN NEXT;

        missing_quantity := missing_quantity - qty;
        EXIT WHEN missing_quantity = 0;
    END LOOP;

    IF missing_quantity > 0 THEN
        RAISE EXCEPTION 'Продукт %: не хватает %', target_product_id, missing_quantity
            USING ERRCODE = 'FS409';
    END IF;
END;
$$;

CREATE FUNCTION food.recipe_needs(target_recipe_id integer, portions integer)
RETURNS TABLE (product_id integer, qty numeric)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    ingredient record;
BEGIN
    IF portions IS NULL OR portions < 1 THEN
        RAISE EXCEPTION 'Проверьте число порций' USING ERRCODE = 'FS422';
    END IF;

    FOR ingredient IN
        SELECT item.product_id, item.qty * portions / recipe.base_portions AS amount,
               product.unit::text AS unit
        FROM public.recipes AS recipe
        JOIN public.recipe_ingredients AS item ON item.recipe_id = recipe.id
        JOIN public.products AS product ON product.id = item.product_id
        WHERE recipe.id = target_recipe_id AND recipe.is_active
        ORDER BY item.product_id
    LOOP
        product_id := ingredient.product_id;
        qty := CASE WHEN ingredient.unit = 'шт' THEN ceil(ingredient.amount)
                    ELSE round(ingredient.amount, 3) END;
        PERFORM food.check_qty(product_id, qty);
        RETURN NEXT;
    END LOOP;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Нет активного рецепта с ингредиентами' USING ERRCODE = 'FS422';
    END IF;
END;
$$;

CREATE FUNCTION food.replace_ingredients(target_recipe_id integer, items jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    ingredient record;
BEGIN
    PERFORM 1 FROM public.recipes
    WHERE id = target_recipe_id AND author_id = food.actor() AND is_active
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE insufficient_privilege;
    END IF;
    IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR items = '[]' THEN
        RAISE EXCEPTION 'Нужен состав' USING ERRCODE = 'FS422';
    END IF;

    DELETE FROM public.recipe_ingredients WHERE recipe_id = target_recipe_id;

    FOR ingredient IN
        SELECT * FROM jsonb_to_recordset(items) AS data (product_id integer, qty numeric)
        ORDER BY product_id
    LOOP
        PERFORM food.check_qty(ingredient.product_id, ingredient.qty);
        INSERT INTO public.recipe_ingredients (recipe_id, product_id, qty)
        VALUES (target_recipe_id, ingredient.product_id, ingredient.qty);
    END LOOP;
END;
$$;

CREATE FUNCTION food.preview_recipe(target_recipe_id integer, servings integer)
RETURNS TABLE (
    product_id integer, needed numeric, missing numeric, known_cost numeric,
    unknown_lines bigint, needs_confirmation boolean, items jsonb
)
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
SET timezone = 'Europe/Moscow'
AS $$
    WITH needs AS (
        SELECT * FROM food.recipe_needs(target_recipe_id, servings)
    ), ordered AS (
        SELECT needs.product_id, needs.qty, batch.id, batch.remaining_qty,
               batch.expires_on, batch.total_cost, batch.initial_qty,
               sum(batch.remaining_qty) OVER (
                   PARTITION BY needs.product_id
                   ORDER BY batch.expires_on NULLS LAST, entry.received_at, batch.id
                   ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
               ) AS prior_qty
        FROM needs
        JOIN product_batches AS batch ON batch.product_id = needs.product_id
        JOIN stock_entries AS entry ON entry.id = batch.entry_id
        WHERE batch.remaining_qty > 0 AND batch.removed_at IS NULL
          AND (batch.expires_on >= current_date OR batch.expires_on IS NULL)
    ), picked AS (
        SELECT *, least(remaining_qty, qty - coalesce(prior_qty, 0)) AS take
        FROM ordered
    )
    SELECT needs.product_id, needs.qty, needs.qty - coalesce(sum(picked.take), 0),
           coalesce(sum(picked.take * picked.total_cost / picked.initial_qty), 0),
           count(*) FILTER (WHERE picked.id IS NOT NULL AND picked.total_cost IS NULL),
           bool_or(picked.id IS NOT NULL AND picked.expires_on IS NULL),
           coalesce(jsonb_agg(jsonb_build_object(
               'batch_id', picked.id, 'qty', picked.take,
               'expected_remaining', picked.remaining_qty, 'expires_on', picked.expires_on
           ) ORDER BY picked.expires_on, picked.id)
           FILTER (WHERE picked.id IS NOT NULL), '[]'::jsonb)
    FROM needs
    LEFT JOIN picked ON picked.product_id = needs.product_id AND picked.take > 0
    GROUP BY needs.product_id, needs.qty
    ORDER BY needs.product_id;
$$;
