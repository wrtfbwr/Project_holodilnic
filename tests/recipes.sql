\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
BEGIN
    ASSERT (SELECT count(*) FROM recipes WHERE author_id IS NULL) = 30;
    ASSERT (SELECT count(*) FROM food.recipe_needs((SELECT id FROM recipes WHERE name = 'Буррито на завтрак'), 2)) = 4;
    ASSERT (
        SELECT need.qty
        FROM food.recipe_needs((SELECT id FROM recipes WHERE name = 'Буррито на завтрак'), 2) AS need
        JOIN products AS product ON product.id = need.product_id
        WHERE product.name = 'Сыр Гауда'
    ) = 60;
END;
$$;
INSERT INTO users (login, password_hash, display_name) VALUES ('test1', '!', 'Тест'), ('test2', '!', 'Тест');
SELECT set_config('foodstock.actor_id', id::text, true) FROM users WHERE login = 'test1';
SET LOCAL ROLE foodstock_app;

DO $$
DECLARE
    actor_id integer := current_setting('foodstock.actor_id')::integer;
    recipe_id_value integer;
    egg_id integer;
    system_recipe_id integer;
BEGIN
    SELECT id INTO STRICT system_recipe_id FROM recipes WHERE name = 'Буррито на завтрак';
    SELECT id INTO STRICT egg_id FROM products WHERE name = 'Яйца';
    INSERT INTO recipes (author_id, name, category, cooking_time_minutes)
    VALUES (actor_id, 'Тест омлет', 'breakfast', 10)
    RETURNING id INTO recipe_id_value;
    ASSERT (SELECT base_portions = 1 AND instructions IS NULL FROM recipes WHERE id = recipe_id_value);
    BEGIN
        INSERT INTO recipes (author_id, name) VALUES (actor_id, ' ТЕСТ ОМЛЕТ ');
        RAISE EXCEPTION 'Дубль';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    BEGIN
        INSERT INTO recipes (author_id, name) VALUES (NULL, 'Подмена');
        RAISE EXCEPTION 'NULL';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        UPDATE recipes SET name = 'Подмена' WHERE id = system_recipe_id;
        RAISE EXCEPTION 'Система';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        INSERT INTO recipe_ingredients VALUES (system_recipe_id, egg_id, 2);
        RAISE EXCEPTION 'Состав';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        UPDATE recipes SET cooking_time_minutes = 0 WHERE id = recipe_id_value;
        RAISE EXCEPTION 'Время';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    INSERT INTO recipe_ingredients VALUES (recipe_id_value, egg_id, 2);
    BEGIN
        INSERT INTO recipe_ingredients VALUES (recipe_id_value, egg_id, 1);
        RAISE EXCEPTION 'Дубль ингредиента';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    BEGIN
        UPDATE recipes SET name = '  ' WHERE id = recipe_id_value;
        RAISE EXCEPTION 'Пустое имя';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    UPDATE recipes SET is_active = false WHERE id = recipe_id_value;
    INSERT INTO recipes (author_id, name) VALUES (actor_id, 'Тест омлет');
    BEGIN
        UPDATE recipes SET is_active = true WHERE id = recipe_id_value;
        RAISE EXCEPTION 'Восстановление';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    PERFORM set_config('foodstock.actor_id', (actor_id + 1)::text, true);
    BEGIN
        UPDATE recipes SET name = 'Чужой' WHERE id = recipe_id_value;
        RAISE EXCEPTION 'Автор';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        DELETE FROM recipes WHERE id = recipe_id_value;
        RAISE EXCEPTION 'Удаление';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;

ROLLBACK;
\echo RECIPES PASS
