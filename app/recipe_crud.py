from collections.abc import Iterator
from contextlib import contextmanager
from decimal import Decimal
from typing import Annotated, TypedDict

from fastapi import APIRouter, Depends
from psycopg import Connection, Error, sql
from psycopg.errors import UniqueViolation
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.auth import CurrentUser, require_same_origin
from app.catalog import Unit
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.recipes import MAX_SERVINGS, Recipe, RecipeCategory, RecipeId
from app.stock import Quantity

router = APIRouter(
    prefix="/recipes",
    tags=["recipes"],
    responses={401: {"model": ErrorBody}, 422: {"model": ValidationErrorBody}},
)

RecipeName = Annotated[
    str, StringConstraints(
        strip_whitespace=True, min_length=1, max_length=100, pattern=r"^[^\x00]+$"
    )
]
BasePortions = Annotated[int, Field(strict=True, ge=1, le=MAX_SERVINGS)]
CookingTime = Annotated[int, Field(strict=True, ge=1, le=32_767)]
Instructions = Annotated[str, StringConstraints(pattern=r"^[^\x00]*$")]


class IngredientInput(BaseModel):
    product_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    qty: Quantity


Ingredients = Annotated[list[IngredientInput], Field(min_length=1)]


class RecipeCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: RecipeName
    base_portions: BasePortions = 1
    category: RecipeCategory | None = None
    cooking_time_minutes: CookingTime | None = None
    instructions: Instructions | None = None
    ingredients: Ingredients


class RecipePatch(TypedDict, total=False):
    __pydantic_config__ = ConfigDict(extra="forbid")

    name: RecipeName
    base_portions: BasePortions
    category: RecipeCategory | None
    cooking_time_minutes: CookingTime | None
    instructions: Instructions | None
    ingredients: Ingredients


class BaseIngredient(BaseModel):
    product_id: int
    product_name: str
    unit: Unit
    qty: Decimal


class RecipeDetails(Recipe):
    author_id: int | None
    instructions: str | None
    can_edit: bool
    ingredients: list[BaseIngredient]


def read_recipe(conn: Connection, recipe_id: int, user_id: int) -> RecipeDetails:
    with conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            SELECT r.id, r.name, r.category, r.base_portions, r.cooking_time_minutes,
                   r.author_id, r.instructions, coalesce(r.author_id = %s, false) AS can_edit,
                   p.id AS product_id, p.name AS product_name, p.unit, trim_scale(i.qty) AS qty
            FROM public.recipes AS r
            JOIN public.recipe_ingredients AS i ON i.recipe_id = r.id
            JOIN public.products AS p ON p.id = i.product_id
            WHERE r.id = %s AND r.is_active
            ORDER BY p.id
            """,
            (user_id, recipe_id),
        ).fetchall()
    if not rows:
        raise ApiError(404, "recipe_not_found", "Рецепт не найден")
    return RecipeDetails(
        **rows[0],
        ingredients=[BaseIngredient.model_validate(row) for row in rows],
    )


def lock_owned_recipe(conn: Connection, recipe_id: int, user_id: int) -> None:
    row = conn.execute(
        "SELECT author_id FROM public.recipes WHERE id = %s AND is_active FOR UPDATE",
        (recipe_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "recipe_not_found", "Рецепт не найден")
    if row[0] != user_id:
        raise ApiError(403, "recipe_edit_forbidden", "Изменить рецепт может только его автор")


def replace_ingredients(
    conn: Connection, recipe_id: int, ingredients: list[IngredientInput]
) -> None:
    lines = [ingredient.model_dump(mode="json") for ingredient in ingredients]
    conn.execute("SELECT food.replace_ingredients(%s, %s)", (recipe_id, Jsonb(lines)))


@contextmanager
def recipe_transaction(pool: ConnectionPool, user_id: int) -> Iterator[Connection]:
    try:
        with actor_transaction(pool, user_id) as conn:
            yield conn
    except UniqueViolation as error:
        if error.diag.constraint_name == "uq_recipes_active_name":
            raise ApiError(409, "recipe_exists", "Рецепт с таким названием уже есть") from error
        if error.diag.constraint_name == "recipe_ingredients_pkey":
            raise ApiError(
                422, "validation_error", "Проверьте состав рецепта",
                fields={"ingredients": "Каждый продукт можно указать один раз"},
            ) from error
        raise
    except Error as error:
        if error.sqlstate in {"FS422", "23514"}:
            raise ApiError(
                422, "validation_error", "Проверьте состав рецепта",
                fields={"ingredients": error.diag.message_primary or "Проверьте ингредиенты"},
            ) from error
        if error.sqlstate == "42501":
            raise ApiError(
                403, "recipe_edit_forbidden", "Изменить рецепт может только его автор"
            ) from error
        raise


@router.get("/{recipe_id}", responses={404: {"model": ErrorBody}})
def get_recipe(recipe_id: RecipeId, pool: Pool, user: CurrentUser) -> RecipeDetails:
    with pool.connection() as conn:
        return read_recipe(conn, recipe_id, user.id)


@router.post(
    "",
    status_code=201,
    dependencies=[Depends(require_same_origin)],
    responses={403: {"model": ErrorBody}, 409: {"model": ErrorBody}},
)
def create_recipe(body: RecipeCreate, pool: Pool, user: CurrentUser) -> RecipeDetails:
    with recipe_transaction(pool, user.id) as conn:
        (recipe_id,) = conn.execute(
            """
            INSERT INTO public.recipes (
                author_id, name, base_portions, category, cooking_time_minutes, instructions
            )
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING id
            """,
            (
                user.id, body.name, body.base_portions, body.category,
                body.cooking_time_minutes, body.instructions,
            ),
        ).fetchone()
        replace_ingredients(conn, recipe_id, body.ingredients)
        return read_recipe(conn, recipe_id, user.id)


@router.patch(
    "/{recipe_id}",
    dependencies=[Depends(require_same_origin)],
    responses={403: {"model": ErrorBody}, 404: {"model": ErrorBody}, 409: {"model": ErrorBody}},
)
def update_recipe(
    recipe_id: RecipeId, body: RecipePatch, pool: Pool, user: CurrentUser
) -> RecipeDetails:
    with recipe_transaction(pool, user.id) as conn:
        lock_owned_recipe(conn, recipe_id, user.id)
        fields = {key: value for key, value in body.items() if key != "ingredients"}
        if fields:
            assignments = sql.SQL(", ").join(
                sql.SQL("{} = %s").format(sql.Identifier(key)) for key in fields
            )
            conn.execute(
                sql.SQL("UPDATE public.recipes SET {} WHERE id = %s").format(assignments),
                (*fields.values(), recipe_id),
            )
        if "ingredients" in body:
            replace_ingredients(conn, recipe_id, body["ingredients"])
        return read_recipe(conn, recipe_id, user.id)


@router.delete(
    "/{recipe_id}",
    status_code=204,
    dependencies=[Depends(require_same_origin)],
    responses={403: {"model": ErrorBody}, 404: {"model": ErrorBody}},
)
def archive_recipe(recipe_id: RecipeId, pool: Pool, user: CurrentUser) -> None:
    with recipe_transaction(pool, user.id) as conn:
        lock_owned_recipe(conn, recipe_id, user.id)
        conn.execute("UPDATE public.recipes SET is_active = false WHERE id = %s", (recipe_id,))
