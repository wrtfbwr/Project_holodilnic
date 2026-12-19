-- Расходы по дням и категориям.
SELECT spending.day, spending.user_id, category.name AS category, spending.spent
FROM public.spending_daily AS spending
JOIN public.categories AS category ON category.id = spending.category_id
ORDER BY spending.day DESC, spending.user_id, category.name;

-- Потребление по продуктам.
SELECT day, product_id, name, unit, sum(qty) AS used
FROM public.usage_daily
WHERE NOT is_loss
GROUP BY day, product_id, name, unit
ORDER BY day DESC, product_id;

-- Стоимость потерь без промежуточного округления.
SELECT (write_off.created_at AT TIME ZONE 'Europe/Moscow')::date AS day, write_off.user_id,
       round(coalesce(sum(usage.cost_at_use), 0), 2) AS losses_known,
       count(*) FILTER (WHERE usage.cost_at_use IS NULL) AS without_price
FROM public.write_offs AS write_off
JOIN public.write_off_reasons AS reason ON reason.id = write_off.reason_id
JOIN public.batch_usage AS usage ON usage.write_off_id = write_off.id
WHERE reason.is_loss AND write_off.cancelled_at IS NULL
GROUP BY day, write_off.user_id
ORDER BY day DESC, write_off.user_id;

-- Продукты с повторным употреблением.
SELECT product.id, product.name,
       count(DISTINCT (movement.kind, coalesce(movement.cooking_id, movement.write_off_id))) AS events
FROM public.stock_movements AS movement
JOIN public.product_batches AS batch ON batch.id = movement.batch_id
JOIN public.products AS product ON product.id = batch.product_id
LEFT JOIN public.active_write_offs AS write_off ON write_off.id = movement.write_off_id
WHERE movement.kind = 'cooking' OR (movement.kind = 'write_off' AND NOT write_off.is_loss)
GROUP BY product.id, product.name
HAVING count(DISTINCT (movement.kind, coalesce(movement.cooking_id, movement.write_off_id))) >= 2
ORDER BY events DESC, product.name
LIMIT 10;

-- Популярность рецептов и средняя стоимость порции.
WITH recipe_totals AS (
    SELECT recipe_id, count(*) AS cook_count,
           sum(portions) AS cooked_portions,
           count(*) FILTER (WHERE total_cost IS NULL) AS unknown_cost_cookings,
           sum(total_cost) / nullif(
               sum(portions) FILTER (WHERE total_cost IS NOT NULL), 0
           ) AS avg_portion_cost
    FROM public.cooking_costs
    GROUP BY recipe_id
), ranked AS (
    SELECT *, rank() OVER (ORDER BY cook_count DESC) AS popularity_rank
    FROM recipe_totals
)
SELECT recipe.id, recipe.name, totals.cook_count, totals.cooked_portions,
       round(totals.avg_portion_cost, 2) AS avg_portion_cost,
       totals.unknown_cost_cookings, totals.popularity_rank
FROM ranked AS totals
JOIN public.recipes AS recipe ON recipe.id = totals.recipe_id
ORDER BY totals.popularity_rank, recipe.name;

-- Что нужно использовать в ближайшие три дня.
SELECT product_id, name, unit, expires_on, sum(remaining_qty) AS qty
FROM public.fridge_batches
WHERE expired IS FALSE
  AND expires_on <= (now() AT TIME ZONE 'Europe/Moscow')::date + 3
GROUP BY product_id, name, unit, expires_on
ORDER BY expires_on, name;

-- Сравнение расходов по месяцам.
WITH monthly AS (
    SELECT month, sum(spent) AS spent
    FROM public.monthly_spending
    GROUP BY month
), compared AS (
    SELECT month, spent, lag(spent) OVER (ORDER BY month) AS previous_spent
    FROM monthly
)
SELECT month, spent, previous_spent, spent - previous_spent AS change
FROM compared
ORDER BY month DESC;

-- Доступные рецепты на одну порцию с известными сроками.
WITH stock AS (
    SELECT product_id, sum(remaining_qty) AS available
    FROM public.fridge_batches
    WHERE expired IS FALSE
    GROUP BY product_id
), requirements AS (
    SELECT recipe.id AS recipe_id, ingredient.product_id,
           CASE
               WHEN product.unit = 'шт' THEN ceil(ingredient.qty / recipe.base_portions)
               ELSE round(ingredient.qty / recipe.base_portions, 3)
           END AS needed
    FROM public.recipes AS recipe
    JOIN public.recipe_ingredients AS ingredient ON ingredient.recipe_id = recipe.id
    JOIN public.products AS product ON product.id = ingredient.product_id
    WHERE recipe.is_active
)
SELECT recipe.id, recipe.name
FROM public.recipes AS recipe
WHERE recipe.is_active
  AND NOT EXISTS (
      SELECT 1
      FROM requirements AS requirement
      LEFT JOIN stock AS available_stock ON available_stock.product_id = requirement.product_id
      WHERE requirement.recipe_id = recipe.id
        AND (requirement.needed <= 0 OR requirement.needed >= 100000000000
             OR requirement.needed > coalesce(available_stock.available, 0))
  )
ORDER BY recipe.name;
