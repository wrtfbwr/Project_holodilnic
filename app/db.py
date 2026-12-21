import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from psycopg_pool import ConnectionPool


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise RuntimeError("DATABASE_URL is required")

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
                "SELECT current_user, revision FROM food.version"
            ).fetchone()

        if database_info != ("foodstock_app", 12):
            raise RuntimeError("Expected FoodStock schema 012 and role foodstock_app")

        app.state.db_pool = pool
        yield
