from fastapi import APIRouter, Depends
from psycopg import Error
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from app.auth import CurrentUser, require_same_origin
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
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
