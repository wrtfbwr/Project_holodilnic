\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
INSERT INTO users (login, password_hash, display_name) VALUES ('ingredient_test', '!', 'Тест');
SELECT set_config('foodstock.actor_id', id::text, true) FROM users WHERE login = 'ingredient_test';
SET LOCAL ROLE foodstock_app;

DO $$
DECLARE
    actor_id integer := current_setting('foodstock.actor_id')::integer;
    recipe_id_value integer;
    egg_id integer;
BEGIN
    SELECT id INTO STRICT egg_id FROM products WHERE name = 'Яйца';

    BEGIN
        INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Пустой тест');
        SET CONSTRAINTS ALL IMMEDIATE;
        RAISE EXCEPTION 'Принят пустой рецепт';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Тест состава')
    RETURNING id INTO recipe_id_value;

    BEGIN
        INSERT INTO recipe_ingredients VALUES (recipe_id_value, egg_id, 1.5);
        RAISE EXCEPTION 'Принята дробная штука';
    EXCEPTION WHEN SQLSTATE 'FS422' THEN NULL;
    END;

    INSERT INTO recipe_ingredients VALUES (recipe_id_value, egg_id, 2);
    SET CONSTRAINTS ALL IMMEDIATE;
    SET CONSTRAINTS ALL DEFERRED;
END;
$$;

RESET ROLE;
DO $$
DECLARE
    recipe_id_value integer;
    product_id_value integer;
BEGIN
    SELECT id INTO STRICT recipe_id_value FROM recipes WHERE name = 'Тест состава';
    SELECT product_id INTO STRICT product_id_value
    FROM recipe_ingredients WHERE recipe_id = recipe_id_value;

    BEGIN
        DELETE FROM recipe_ingredients WHERE recipe_id = recipe_id_value;
        SET CONSTRAINTS ALL IMMEDIATE;
        RAISE EXCEPTION 'Удалён последний ингредиент';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    DELETE FROM recipe_ingredients WHERE recipe_id = recipe_id_value;
    INSERT INTO recipe_ingredients VALUES (recipe_id_value, product_id_value, 3);
    SET CONSTRAINTS ALL IMMEDIATE;
END;
$$;
ROLLBACK;
\echo INGREDIENTS PASS
