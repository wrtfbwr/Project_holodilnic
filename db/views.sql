CREATE VIEW household_members AS
SELECT id, display_name
FROM users;

CREATE VIEW fridge_batches AS
SELECT batch.id AS batch_id, batch.product_id, product.name, product.unit,
       batch.remaining_qty, batch.expires_on,
       batch.expires_on < (now() AT TIME ZONE 'Europe/Moscow')::date AS expired
FROM product_batches AS batch
JOIN products AS product ON product.id = batch.product_id
WHERE batch.remaining_qty > 0 AND batch.removed_at IS NULL;

CREATE VIEW active_write_offs AS
SELECT write_off.id, write_off.user_id, write_off.created_at, write_off.reason_id,
       reason.name AS reason, reason.is_loss,
       CASE WHEN count(*) = count(usage.cost_at_use)
            THEN round(sum(usage.cost_at_use), 2) END AS total_cost,
       CASE WHEN NOT reason.is_loss THEN 0
            WHEN count(*) = count(usage.cost_at_use)
            THEN round(sum(usage.cost_at_use), 2) END AS loss,
       round(coalesce(sum(usage.cost_at_use), 0), 2) AS known_cost,
       count(*) - count(usage.cost_at_use) AS unknown_lines
FROM write_offs AS write_off
JOIN write_off_reasons AS reason ON reason.id = write_off.reason_id
JOIN batch_usage AS usage ON usage.write_off_id = write_off.id
WHERE write_off.cancelled_at IS NULL
GROUP BY write_off.id, reason.id;

CREATE VIEW cooking_costs AS
SELECT cooking.id AS cooking_id, cooking.recipe_id, cooking.recipe_name,
       cooking.user_id, cooking.cooked_at, cooking.portions,
       CASE WHEN count(*) = count(usage.cost_at_use)
            THEN round(sum(usage.cost_at_use), 2) END AS total_cost,
       CASE WHEN count(*) = count(usage.cost_at_use)
            THEN round(round(sum(usage.cost_at_use), 2) / cooking.portions, 2) END AS per_portion,
       round(coalesce(sum(usage.cost_at_use), 0), 2) AS known_cost,
       count(*) - count(usage.cost_at_use) AS unknown_lines
FROM cookings AS cooking
JOIN batch_usage AS usage ON usage.cooking_id = cooking.id
WHERE cooking.cancelled_at IS NULL
GROUP BY cooking.id;

CREATE VIEW stock_movements AS
SELECT batch.id AS batch_id, batch.initial_qty AS qty_delta, entry.entry_type::text AS kind,
       entry.received_at AS created_at, entry.user_id, entry.id AS entry_id,
       NULL::integer AS cooking_id, NULL::integer AS write_off_id
FROM product_batches AS batch
JOIN stock_entries AS entry ON entry.id = batch.entry_id
WHERE batch.removed_at IS NULL
UNION ALL
SELECT usage.batch_id, -usage.qty,
       CASE WHEN usage.cooking_id IS NOT NULL THEN 'cooking' ELSE 'write_off' END,
       coalesce(cooking.cooked_at, write_off.created_at),
       coalesce(cooking.user_id, write_off.user_id),
       NULL::integer, usage.cooking_id, usage.write_off_id
FROM batch_usage AS usage
LEFT JOIN cookings AS cooking ON cooking.id = usage.cooking_id
LEFT JOIN write_offs AS write_off ON write_off.id = usage.write_off_id
WHERE write_off.cancelled_at IS NULL AND cooking.cancelled_at IS NULL;

CREATE VIEW balance_errors AS
SELECT batch.id, batch.remaining_qty, coalesce(sum(movement.qty_delta), 0) AS calculated
FROM product_batches AS batch
LEFT JOIN stock_movements AS movement ON movement.batch_id = batch.id
WHERE batch.removed_at IS NULL
GROUP BY batch.id
HAVING coalesce(sum(movement.qty_delta), 0) <> batch.remaining_qty;

CREATE VIEW spending_daily AS
SELECT (entry.received_at AT TIME ZONE 'Europe/Moscow')::date AS day,
       entry.user_id, product.category_id, sum(batch.total_cost) AS spent
FROM stock_entries AS entry
JOIN product_batches AS batch ON entry.id = batch.entry_id
JOIN products AS product ON product.id = batch.product_id
WHERE entry.entry_type = 'purchase' AND batch.removed_at IS NULL
GROUP BY day, entry.user_id, product.category_id;

CREATE VIEW usage_daily AS
SELECT (movement.created_at AT TIME ZONE 'Europe/Moscow')::date AS day,
       movement.user_id, batch.product_id, product.name, product.unit,
       coalesce(reason.is_loss, false) AS is_loss, sum(usage.qty) AS qty,
       round(coalesce(sum(usage.cost_at_use), 0), 2) AS known_cost,
       count(*) - count(usage.cost_at_use) AS unknown_lines,
       count(*) AS lines
FROM batch_usage AS usage
JOIN stock_movements AS movement ON movement.batch_id = usage.batch_id
    AND (movement.cooking_id = usage.cooking_id OR movement.write_off_id = usage.write_off_id)
JOIN product_batches AS batch ON batch.id = usage.batch_id
JOIN products AS product ON product.id = batch.product_id
LEFT JOIN write_offs AS write_off ON write_off.id = usage.write_off_id
LEFT JOIN write_off_reasons AS reason ON reason.id = write_off.reason_id
GROUP BY day, movement.user_id, batch.product_id, product.name, product.unit, coalesce(reason.is_loss, false);

CREATE VIEW food.version AS
SELECT 12 AS revision;

CREATE MATERIALIZED VIEW public.monthly_spending AS
SELECT date_trunc('month', day::timestamp)::date AS month, user_id, category_id, sum(spent) AS spent
FROM public.spending_daily
GROUP BY month, user_id, category_id;

CREATE UNIQUE INDEX monthly_spending_key ON public.monthly_spending (month, user_id, category_id);
