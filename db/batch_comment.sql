ALTER TABLE public.product_batches
    ADD COLUMN comment text CHECK (char_length(comment) <= 300);
