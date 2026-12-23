import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import psycopg
from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError

from app.auth import load_auth_settings, router as auth_router
from app.catalog import router as catalog_router
from app.cookings import router as cookings_router
from app.db import maintain_monthly_spending, open_database, refresh_monthly_spending
from app.errors import ApiError, api_error_response, validation_error_response
from app.recipe_crud import router as recipe_crud_router
from app.recipes import router as recipes_router
from app.reports import router as reports_router
from app.stock import router as stock_router
from app.write_offs import router as write_offs_router


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.auth = load_auth_settings()
    with open_database() as pool:
        app.state.db_pool = pool
        await asyncio.to_thread(refresh_monthly_spending, pool)
        stop = asyncio.Event()
        refresh_task = asyncio.create_task(maintain_monthly_spending(pool, stop))
        try:
            yield
        finally:
            stop.set()
            await refresh_task


app = FastAPI(title="FoodStock API", lifespan=lifespan)
app.add_exception_handler(ApiError, api_error_response)
app.add_exception_handler(RequestValidationError, validation_error_response)
app.include_router(auth_router)
app.include_router(catalog_router)
app.include_router(stock_router)
app.include_router(recipes_router)
app.include_router(recipe_crud_router)
app.include_router(cookings_router)
app.include_router(write_offs_router)
app.include_router(reports_router)


@app.get("/health")
def health(request: Request) -> dict[str, str]:
    try:
        with request.app.state.db_pool.connection() as conn:
            conn.execute("SELECT 1")
    except psycopg.Error as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable",
        ) from error

    return {"status": "ok"}
