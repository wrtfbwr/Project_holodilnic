import asyncio
import logging
import os
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated

import psycopg
from fastapi import Depends, Request
from psycopg import Connection
from psycopg_pool import ConnectionPool


logger = logging.getLogger(__name__)


@contextmanager
def open_database() -> Iterator[ConnectionPool]:
    database_url = os.environ.get("DATABASE_URL", "")
    if not database_url and not all(
        os.environ.get(key) for key in ("PGHOST", "PGDATABASE", "PGUSER")
    ):
        raise RuntimeError("Set DATABASE_URL or PGHOST, PGDATABASE and PGUSER")

    with ConnectionPool(
        conninfo=database_url,
        kwargs={"autocommit": True, "connect_timeout": 5},
        min_size=1,
        max_size=5,
        timeout=5,
        open=False,
    ) as pool:
        pool.wait(timeout=5)
        with pool.connection() as conn:
            database_info = conn.execute(
                """
                SELECT current_user, revision, to_regclass('food.auth_sessions') IS NOT NULL,
                       to_regprocedure('food.refresh_monthly_spending()') IS NOT NULL,
                       to_regprocedure('food.lock_write_off_batches(jsonb)') IS NOT NULL
                FROM food.version
                """
            ).fetchone()

        if not database_info or database_info[:2] != ("foodstock_app", 12):
            raise RuntimeError("Expected FoodStock schema 012 and role foodstock_app")
        if not database_info[2]:
            raise RuntimeError("Apply migrations/001_auth_sessions.sql before starting the API")
        if not database_info[3]:
            raise RuntimeError("Apply migrations/002_monthly_spending.sql before starting the API")
        if not database_info[4]:
            raise RuntimeError("Apply migrations/003_write_off_product_snapshot.sql before starting the API")

        yield pool


def refresh_monthly_spending(pool: ConnectionPool) -> None:
    with pool.connection() as conn, conn.transaction():
        conn.execute("SET LOCAL statement_timeout = '30s'")
        conn.execute("SELECT food.refresh_monthly_spending()")


async def maintain_monthly_spending(pool: ConnectionPool, stop: asyncio.Event) -> None:
    while True:
        try:
            await asyncio.wait_for(stop.wait(), timeout=60)
            return
        except TimeoutError:
            try:
                await asyncio.to_thread(refresh_monthly_spending, pool)
            except psycopg.Error:
                logger.exception("Could not refresh monthly_spending")


def get_pool(request: Request) -> ConnectionPool:
    return request.app.state.db_pool


Pool = Annotated[ConnectionPool, Depends(get_pool)]


@contextmanager
def actor_transaction(pool: ConnectionPool, user_id: int) -> Iterator[Connection]:
    with pool.connection() as conn, conn.transaction():
        conn.execute("SELECT set_config('foodstock.actor_id', %s, true)", (str(user_id),))
        yield conn
