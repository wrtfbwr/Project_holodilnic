from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from psycopg import Error
from psycopg.rows import dict_row
from pydantic import BaseModel, Field

from app.auth import current_user
from app.catalog import Unit
from app.db import Pool
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination

router = APIRouter(
    prefix="/recipes",
    tags=["recipes"],
    dependencies=[Depends(current_user)],
    responses={401: {"model": ErrorBody}, 422: {"model": ValidationErrorBody}},
)

RecipeCategory = Literal["breakfast", "main_course", "soup", "salad", "snack", "dessert", "drink"]
RecipeStatus = Literal["available", "needs_confirmation", "missing"]
RecipeId = Annotated[int, Path(gt=0, le=2_147_483_647)]
Servings = Annotated[int, Query(ge=1, le=100)]


class RecipeFilters(Pagination):
    q: str = Field(default="", max_length=128, pattern=r"^[^\x00]*$")
    category: RecipeCategory | None = None


class Recipe(BaseModel):
    id: int
    name: str
    category: RecipeCategory | None
    base_portions: int
    cooking_time_minutes: int | None


class MissingIngredient(BaseModel):
    product_id: int
    product_name: str
    unit: Unit
    missing_qty: Decimal


class RecipeIngredient(MissingIngredient):
    required_qty: Decimal
    needs_confirmation: bool


class RecipePreview(Recipe):
    instructions: str | None
    servings: int
    status: RecipeStatus
    needs_confirmation: bool
    ingredients: list[RecipeIngredient]


@router.get("")
def list_recipes(filters: Annotated[RecipeFilters, Query()], pool: Pool) -> Page[Recipe]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT id, name, category, base_portions, cooking_time_minutes
                FROM public.recipes
                WHERE is_active
                  AND (%(category)s::public.recipe_category IS NULL OR category = %(category)s)
                  AND strpos(food.product_key(name), food.product_key(%(q)s)) > 0
            )
            SELECT page.*, summary.total
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT id, name, category, base_portions, cooking_time_minutes
                FROM matching
                ORDER BY name, id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.name, page.id
            """,
            {
                "category": filters.category,
                "q": filters.q,
                "limit": filters.limit,
                "offset": filters.offset,
            },
        ).fetchall()
    return Page[Recipe](
        items=[Recipe.model_validate(row) for row in rows if row["id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
    )


@router.get("/{recipe_id}/preview", responses={404: {"model": ErrorBody}})
def preview_recipe(recipe_id: RecipeId, pool: Pool, servings: Servings = 1) -> RecipePreview:
    try:
        with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
            rows = cursor.execute(
                """
                WITH selected AS MATERIALIZED (
                    SELECT id, name, category, base_portions, cooking_time_minutes, instructions
                    FROM public.recipes
                    WHERE id = %s AND is_active
                )
                SELECT selected.*, need.product_id, product.name AS product_name, product.unit,
                       trim_scale(need.needed) AS required_qty,
                       trim_scale(need.missing) AS missing_qty, need.needs_confirmation
                FROM selected
                CROSS JOIN LATERAL food.preview_recipe(selected.id, %s) AS need
                JOIN public.products AS product ON product.id = need.product_id
                ORDER BY need.product_id
                """,
                (recipe_id, servings),
            ).fetchall()
    except Error as error:
        if error.sqlstate != "FS422":
            raise
        raise ApiError(
            422,
            "validation_error",
            "Проверьте число порций",
            fields={"servings": "Выберите другое число порций для этого рецепта"},
        ) from error

    if not rows:
        raise ApiError(404, "recipe_not_found", "Рецепт не найден")

    ingredients = [RecipeIngredient.model_validate(row) for row in rows]
    needs_confirmation = any(item.needs_confirmation for item in ingredients)
    if any(item.missing_qty > 0 for item in ingredients):
        status = "missing"
    elif needs_confirmation:
        status = "needs_confirmation"
    else:
        status = "available"
    recipe = Recipe.model_validate(rows[0])
    return RecipePreview(
        **recipe.model_dump(),
        instructions=rows[0]["instructions"],
        servings=servings,
        status=status,
        needs_confirmation=needs_confirmation,
        ingredients=ingredients,
    )
