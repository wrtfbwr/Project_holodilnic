import os
import threading
from uuid import uuid4
from concurrent.futures import ThreadPoolExecutor

import psycopg
from psycopg.types.json import Jsonb


def race(dsn, actor_id, query, params):
    sync = threading.Barrier(2, timeout=8)

    def request(_):
        try:
            with psycopg.connect(dsn) as conn:
                conn.execute("SET LOCAL statement_timeout = '6s'")
                conn.execute("SET LOCAL ROLE foodstock_app")
                conn.execute("SELECT set_config('foodstock.actor_id', %s, true)", (str(actor_id),))
                sync.wait()
                conn.execute(query, params)
            return "OK"
        except psycopg.Error as error:
            if error.sqlstate != "FS409":
                raise
            return error.sqlstate

    with ThreadPoolExecutor(2) as pool:
        outcome = sorted(pool.map(request, range(2)))
    assert outcome == ["FS409", "OK"], outcome


def main():
    dsn = os.environ["TEST_DSN"]
    with psycopg.connect(dsn) as conn:
        actor_id = conn.execute(
            "INSERT INTO users (login, password_hash, display_name) "
            "VALUES (%s, '!', 'Concurrency test') RETURNING id",
            (uuid4().hex,),
        ).fetchone()[0]
        conn.execute("SELECT set_config('foodstock.actor_id', %s, true)", (str(actor_id),))
        product_id = conn.execute(
            "SELECT id FROM products WHERE name = 'Сыр Гауда'"
        ).fetchone()[0]
        entry_id = conn.execute(
            "SELECT food.register_entry('gift', %s)",
            (Jsonb([{"product_id": product_id, "qty": 40}]),),
        ).fetchone()[0]
        batch_id = conn.execute(
            "SELECT id FROM product_batches WHERE entry_id = %s", (entry_id,)
        ).fetchone()[0]
        reason_id = conn.execute(
            "SELECT id FROM write_off_reasons WHERE NOT is_loss LIMIT 1"
        ).fetchone()[0]

    items = Jsonb([{
        "batch_id": batch_id, "qty": 40, "expected_remaining": 40, "confirm_unknown": True,
    }])
    race(dsn, actor_id, "SELECT food.write_off_many(%s, %s, %s)", (actor_id, reason_id, items))

    with psycopg.connect(dsn) as conn:
        assert conn.execute(
            "SELECT remaining_qty FROM product_batches WHERE id = %s", (batch_id,)
        ).fetchone()[0] == 0
        [(event_id,)] = conn.execute(
            "SELECT id FROM write_offs WHERE user_id = %s", (actor_id,)
        ).fetchall()

    race(dsn, actor_id, "SELECT food.cancel_write_off(%s, %s)", (actor_id, event_id))

    with psycopg.connect(dsn) as conn:
        assert conn.execute(
            "SELECT remaining_qty FROM product_batches WHERE id = %s", (batch_id,)
        ).fetchone()[0] == 40
        assert conn.execute("SELECT count(*) FROM balance_errors").fetchone()[0] == 0
    print("CONCURRENCY PASS")


if __name__ == "__main__":
    main()
