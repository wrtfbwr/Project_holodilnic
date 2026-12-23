from datetime import datetime
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query
from psycopg import Error
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from app.auth import CurrentUser, current_user, require_same_origin
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination
from app.recipes import MAX_SERVINGS
from app.stock import BatchUsageItem, HistoryFilters

router = APIRouter(prefix="/cookings", tags=["cookings"], responses={401: {"model": ErrorBody}})


class CookingCreate(BaseModel):
    recipe_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    servings: int = Field(strict=True, ge=1, le=MAX_SERVINGS)
    items: list[BatchUsageItem] = Field(min_length=1)


class CookingCreated(BaseModel):
    cooking_id: int
    total_cost: Decimal | None
    per_portion: Decimal | None
    known_cost: Decimal
    unknown_lines: int


class CookingFilters(HistoryFilters):
    recipe_id: int | None = Field(default=None, gt=0, le=2_147_483_647)
    cancelled: bool | None = None


class CookedRecipeFilters(Pagination):
    q: str = Field(default="", max_length=128, pattern=r"^[^\x00]*$")


class CookedRecipe(BaseModel):
    id: int
    name: str


class CookingEvent(BaseModel):
    """Стоимость отменённой готовки передаётся как null."""

    cooking_id: int
    recipe_id: int | None
    recipe_name: str
    user_id: int
    display_name: str | None
    servings: int
    cooked_at: datetime
    cancelled_at: datetime | None
    can_cancel: bool
    total_cost: Decimal | None
    per_portion: Decimal | None
    known_cost: Decimal | None
    unknown_lines: int | None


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
            with conn.cursor(row_factory=dict_row) as cursor:
                costs = cursor.execute(
                    """
                    SELECT cooking_id, total_cost, per_portion, known_cost, unknown_lines
                    FROM public.cooking_costs
                    WHERE cooking_id = %s
                    """,
                    (cooking_id,),
                ).fetchone()
            created = CookingCreated.model_validate(costs)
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

    return created


@router.get("", responses={422: {"model": ValidationErrorBody}})
def list_cookings(
    filters: Annotated[CookingFilters, Query()], pool: Pool, user: CurrentUser
) -> Page[CookingEvent]:
    params = filters.query_parameters() | {"actor_id": user.id}
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT id AS cooking_id, recipe_id, recipe_name, user_id,
                       portions AS servings, cooked_at, cancelled_at
                FROM public.cookings
                WHERE (%(user_id)s::integer IS NULL OR user_id = %(user_id)s)
                  AND (%(recipe_id)s::integer IS NULL OR recipe_id = %(recipe_id)s)
                  AND (%(date_from)s::date IS NULL OR cooked_at >=
                       (%(date_from)s::timestamp AT TIME ZONE 'Europe/Moscow'))
                  AND (%(date_to)s::date IS NULL OR cooked_at <
                       (%(date_to)s::timestamp AT TIME ZONE 'Europe/Moscow'))
                  AND (%(cancelled)s::boolean IS NULL OR (cancelled_at IS NOT NULL) = %(cancelled)s)
            )
            SELECT page.*, summary.total, member.display_name,
                   costs.total_cost, costs.per_portion, costs.known_cost, costs.unknown_lines,
                   page.user_id = %(actor_id)s AND page.cancelled_at IS NULL AS can_cancel
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT * FROM matching
                ORDER BY cooked_at DESC, cooking_id DESC
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            LEFT JOIN public.cooking_costs AS costs ON costs.cooking_id = page.cooking_id
            ORDER BY page.cooked_at DESC, page.cooking_id DESC
            """,
            params,
        ).fetchall()
    return Page[CookingEvent](
        items=[CookingEvent.model_validate(row) for row in rows if row["cooking_id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
    )


@router.get(
    "/recipes",
    dependencies=[Depends(current_user)],
    responses={422: {"model": ValidationErrorBody}},
)
def list_cooked_recipes(
    filters: Annotated[CookedRecipeFilters, Query()], pool: Pool
) -> Page[CookedRecipe]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT recipe.id, recipe.name
                FROM public.recipes AS recipe
                WHERE EXISTS (
                    SELECT 1 FROM public.cookings AS cooking
                    WHERE cooking.recipe_id = recipe.id
                      AND (
                          strpos(food.product_key(recipe.name), food.product_key(%(q)s)) > 0
                          OR strpos(food.product_key(cooking.recipe_name), food.product_key(%(q)s)) > 0
                      )
                )
            )
            SELECT page.*, summary.total
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT id, name FROM matching ORDER BY name, id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.name, page.id
            """,
            filters.model_dump(),
        ).fetchall()
    return Page[CookedRecipe](
        items=[CookedRecipe.model_validate(row) for row in rows if row["id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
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
