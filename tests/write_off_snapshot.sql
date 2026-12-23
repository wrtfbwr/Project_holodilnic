\set ON_ERROR_STOP on
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL timezone = 'Europe/Moscow';
SET LOCAL ROLE foodstock_app;

DO $$
DECLARE
    actor_id integer;
    cheese_id integer;
    butter_id integer;
    reason_id_value integer;
    receipt integer;
    batch_id_value integer;
    original_item jsonb;
BEGIN
    actor_id := food.create_user('write_off_snapshot_test', '$argon2id$test', 'Тест');
    PERFORM set_config('foodstock.actor_id', actor_id::text, true);
    SELECT id INTO STRICT cheese_id FROM products WHERE name = 'Сыр Гауда';
    SELECT id INTO STRICT butter_id FROM products WHERE name = 'Сливочное масло';
    SELECT id INTO STRICT reason_id_value FROM write_off_reasons WHERE NOT is_loss LIMIT 1;

    receipt := food.register_entry('purchase', jsonb_build_array(jsonb_build_object(
        'product_id', cheese_id, 'qty', 100, 'total_cost', 80, 'expires_on', current_date + 3
    )));
    SELECT id INTO STRICT batch_id_value FROM product_batches WHERE entry_id = receipt;
    original_item := jsonb_build_object(
        'batch_id', batch_id_value, 'expected_product_id', cheese_id,
        'qty', 20, 'expected_remaining', 100
    );

    PERFORM food.edit_batch(batch_id_value, butter_id, 100, 80, current_date + 3, NULL);
    BEGIN
        PERFORM food.write_off_many(actor_id, reason_id_value, jsonb_build_array(original_item));
        RAISE EXCEPTION 'Списание со старым продуктом принято';
    EXCEPTION WHEN SQLSTATE 'FS409' THEN NULL;
    END;

    ASSERT NOT EXISTS (SELECT FROM write_offs WHERE user_id = actor_id);
    ASSERT (SELECT remaining_qty FROM product_batches WHERE id = batch_id_value) = 100;

    PERFORM food.write_off_many(actor_id, reason_id_value, jsonb_build_array(
        original_item || jsonb_build_object('expected_product_id', butter_id)
    ));
    ASSERT (SELECT remaining_qty FROM product_batches WHERE id = batch_id_value) = 80;
    ASSERT (SELECT count(*) FROM batch_usage WHERE batch_id = batch_id_value) = 1;
END;
$$;

ROLLBACK;
\echo WRITE-OFF PRODUCT SNAPSHOT PASS
