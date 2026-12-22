from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query
from psycopg import Error
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from app.auth import CurrentUser, require_same_origin
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination
from app.recipes import MAX_SERVINGS
from app.stock import Quantity

router = APIRouter(prefix="/cookings", tags=["cookings"], responses={401: {"model": ErrorBody}})


class CookingItem(BaseModel):
    batch_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    qty: Quantity
    expected_remaining: Quantity
    confirm_unknown: bool = Field(default=False, strict=True)


class CookingCreate(BaseModel):
    recipe_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    servings: int = Field(strict=True, ge=1, le=MAX_SERVINGS)
    items: list[CookingItem] = Field(min_length=1)


class CookingCreated(BaseModel):
    cooking_id: int


class CookingEvent(BaseModel):
    cooking_id: int
    recipe_id: int | None
    recipe_name: str
    user_id: int
    display_name: str | None
    servings: int
    cooked_at: datetime
    cancelled_at: datetime | None
    can_cancel: bool


@router.post(
    "",
    status_code=201,
    dependencies=[Depends(require_same_origin)],
    responses={
        403: {"model": ErrorBody},
        409: {"model": ErrorBody},
        422: {"model": ValidationErrorBody},
    },
)
def create_cooking(body: CookingCreate, pool: Pool, user: CurrentUser) -> CookingCreated:
    items = [item.model_dump(mode="json") for item in body.items]
    try:
        with actor_transaction(pool, user.id) as conn:
            (cooking_id,) = conn.execute(
                """
                SELECT (food.cook_recipe(%s, %s, %s, %s)->>'cooking_id')::integer
                """,
                (user.id, body.recipe_id, body.servings, Jsonb(items)),
            ).fetchone()
    except Error as error:
        if error.sqlstate == "FS409":
            raise ApiError(
                409, "cooking_conflict", "Условия готовки изменились. Обновите предпросмотр"
            ) from error
        if error.sqlstate == "FS422":
            raise ApiError(
                422,
                "validation_error",
                "Проверьте план готовки",
                fields={"items": error.diag.message_primary or "Обновите предпросмотр"},
            ) from error
        raise

    return CookingCreated(cooking_id=cooking_id)


@router.get("", responses={422: {"model": ValidationErrorBody}})
def list_cookings(
    pagination: Annotated[Pagination, Query()], pool: Pool, user: CurrentUser
) -> Page[CookingEvent]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            SELECT page.*, summary.total, member.display_name,
                   page.user_id = %(user_id)s AND page.cancelled_at IS NULL AS can_cancel
            FROM (SELECT count(*) AS total FROM public.cookings) AS summary
            LEFT JOIN (
                SELECT id AS cooking_id, recipe_id, recipe_name, user_id,
                       portions AS servings, cooked_at, cancelled_at
                FROM public.cookings
                ORDER BY cooked_at DESC, id DESC
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            ORDER BY page.cooked_at DESC, page.cooking_id DESC
            """,
            {"user_id": user.id, "limit": pagination.limit, "offset": pagination.offset},
        ).fetchall()
    return Page[CookingEvent](
        items=[CookingEvent.model_validate(row) for row in rows if row["cooking_id"] is not None],
        limit=pagination.limit,
        offset=pagination.offset,
        total=rows[0]["total"],
    )


@router.post(
    "/{cooking_id}/cancel",
    status_code=204,
    dependencies=[Depends(require_same_origin)],
    responses={
        403: {"model": ErrorBody},
        409: {"model": ErrorBody},
        422: {"model": ValidationErrorBody},
    },
)
def cancel_cooking(
    cooking_id: Annotated[int, Path(gt=0, le=2_147_483_647)], pool: Pool, user: CurrentUser
) -> None:
    try:
        with actor_transaction(pool, user.id) as conn:
            conn.execute("SELECT food.cancel_cooking(%s, %s)", (user.id, cooking_id))
    except Error as error:
        if error.sqlstate == "42501":
            raise ApiError(
                403, "cancellation_forbidden", "Отменить готовку может только её автор"
            ) from error
        if error.sqlstate == "FS409":
            raise ApiError(409, "cooking_already_cancelled", "Готовка уже отменена") from error
        raise
