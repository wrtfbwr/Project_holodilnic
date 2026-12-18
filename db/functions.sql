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
