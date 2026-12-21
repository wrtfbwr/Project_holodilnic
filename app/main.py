import psycopg
from fastapi import FastAPI, HTTPException, Request, status

from app.db import lifespan

app = FastAPI(title="FoodStock API", lifespan=lifespan)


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
