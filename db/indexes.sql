CREATE INDEX batches_fefo ON public.product_batches (product_id, expires_on, id)
WHERE remaining_qty > 0;

CREATE INDEX usage_cooking ON public.batch_usage (cooking_id)
WHERE cooking_id IS NOT NULL;

CREATE INDEX usage_disposal ON public.batch_usage (write_off_id)
WHERE write_off_id IS NOT NULL;

CREATE UNIQUE INDEX uq_products_name ON public.products (food.product_key(name));

CREATE UNIQUE INDEX uq_recipes_active_name ON recipes (food.product_key(name))
WHERE is_active;

CREATE INDEX entries_by_user ON stock_entries (user_id, received_at);

CREATE INDEX batches_by_entry ON product_batches (entry_id);

CREATE INDEX ingredient_product ON recipe_ingredients (product_id);

CREATE INDEX cooking_recipe ON cookings (recipe_id);

CREATE INDEX write_off_reason ON write_offs (reason_id);

CREATE INDEX products_category ON products (category_id);

CREATE INDEX cook_user_time ON cookings (user_id, cooked_at);

CREATE INDEX write_user_time ON write_offs (user_id, created_at);

CREATE INDEX recipes_author ON recipes (author_id);
