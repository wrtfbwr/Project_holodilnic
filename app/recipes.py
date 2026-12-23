import json
from datetime import date
from decimal import Decimal
from functools import partial
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from psycopg import Error
from psycopg.rows import dict_row
from psycopg.types.json import set_json_loads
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
SuggestionStatus = Literal[RecipeStatus, "unsupported_portions"]
MAX_SERVINGS = 100
RecipeId = Annotated[int, Path(gt=0, le=2_147_483_647)]
Servings = Annotated[int, Query(ge=1, le=MAX_SERVINGS)]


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


class PlannedBatch(BaseModel):
    batch_id: int
    qty: Decimal
    expected_remaining: Decimal
    expires_on: date | None


class RecipeIngredient(MissingIngredient):
    required_qty: Decimal
    needs_confirmation: bool
    batches: list[PlannedBatch]


class RecipePreview(Recipe):
    instructions: str | None
    servings: int
    status: RecipeStatus
    needs_confirmation: bool
    ingredients: list[RecipeIngredient]
    estimated_total_cost: Decimal | None = Field(
        description="Стоимость всех порций, null при нехватке продуктов или неизвестной цене"
    )
    estimated_per_portion: Decimal | None
    known_cost: Decimal = Field(description="Стоимость подобранных партий с известной ценой")
    unknown_lines: int = Field(description="Количество подобранных партий без известной цены")


class SuggestionFilters(RecipeFilters):
    servings: int = Field(default=1, ge=1, le=MAX_SERVINGS)
    status: SuggestionStatus | None = None


class RecipeSuggestion(Recipe):
    status: SuggestionStatus
    needs_confirmation: bool
    missing_ingredients: list[MissingIngredient]


class RecipeSuggestions(Page[RecipeSuggestion]):
    servings: int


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


@router.get("/suggestions")
def suggest_recipes(
    filters: Annotated[SuggestionFilters, Query()], pool: Pool
) -> RecipeSuggestions:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT id, name, category, base_portions, cooking_time_minutes
                FROM public.recipes
                WHERE is_active
                  AND (%(category)s::public.recipe_category IS NULL OR category = %(category)s)
                  AND strpos(food.product_key(name), food.product_key(%(q)s)) > 0
            ),
            requirements AS (
                -- Match food.recipe_needs rounding. Validate the range per recipe below.
                SELECT r.id AS recipe_id, p.id AS product_id, p.name AS product_name, p.unit,
                       CASE WHEN p.unit = 'шт' THEN ceil(scaled.qty)
                            ELSE round(scaled.qty, 3) END AS required_qty
                FROM matching AS r
                JOIN public.recipe_ingredients AS i ON i.recipe_id = r.id
                JOIN public.products AS p ON p.id = i.product_id
                CROSS JOIN LATERAL (
                    SELECT i.qty * %(servings)s / r.base_portions AS qty
                ) AS scaled
            ),
            stock AS (
                SELECT product_id,
                       sum(remaining_qty) FILTER (WHERE expired IS FALSE) AS valid_qty,
                       sum(remaining_qty) FILTER (WHERE expired IS NULL) AS unknown_qty
                FROM public.fridge_batches
                WHERE expired IS NOT TRUE
                  AND product_id IN (SELECT product_id FROM requirements)
                GROUP BY product_id
            ),
            ingredient_status AS (
                SELECT requirements.*,
                       greatest(required_qty - coalesce(stock.valid_qty, 0)
                                - coalesce(stock.unknown_qty, 0), 0) AS missing_qty,
                       required_qty > coalesce(stock.valid_qty, 0)
                           AND coalesce(stock.unknown_qty, 0) > 0 AS needs_confirmation
                FROM requirements
                LEFT JOIN stock USING (product_id)
            ),
            recipe_status AS (
                SELECT recipe_id, bool_or(needs_confirmation) AS needs_confirmation,
                       CASE
                           WHEN NOT bool_and(required_qty > 0 AND required_qty < 100000000000)
                               THEN 'unsupported_portions'
                           WHEN bool_or(missing_qty > 0) THEN 'missing'
                           WHEN bool_or(needs_confirmation) THEN 'needs_confirmation'
                           ELSE 'available'
                       END AS status,
                       coalesce(
                           jsonb_agg(jsonb_build_object(
                               'product_id', product_id, 'product_name', product_name,
                               'unit', unit, 'missing_qty', trim_scale(missing_qty)::text
                           ) ORDER BY product_id) FILTER (WHERE missing_qty > 0),
                           '[]'::jsonb
                       ) AS missing_ingredients
                FROM ingredient_status
                GROUP BY recipe_id
            ),
            filtered AS (
                SELECT matching.*, recipe_status.status,
                       CASE WHEN recipe_status.status = 'unsupported_portions' THEN false
                            ELSE recipe_status.needs_confirmation END AS needs_confirmation,
                       CASE WHEN recipe_status.status = 'unsupported_portions' THEN '[]'::jsonb
                            ELSE recipe_status.missing_ingredients END AS missing_ingredients
                FROM matching
                JOIN recipe_status ON recipe_status.recipe_id = matching.id
                WHERE %(status)s::text IS NULL OR recipe_status.status = %(status)s
            )
            SELECT page.*, summary.total
            FROM (SELECT count(*) AS total FROM filtered) AS summary
            LEFT JOIN (
                SELECT *
                FROM filtered
                ORDER BY name, id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.name, page.id
            """,
            {
                "category": filters.category,
                "q": filters.q,
                "servings": filters.servings,
                "status": filters.status,
                "limit": filters.limit,
                "offset": filters.offset,
            },
        ).fetchall()
    return RecipeSuggestions(
        items=[RecipeSuggestion.model_validate(row) for row in rows if row["id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
        servings=filters.servings,
    )


@router.get("/{recipe_id}/preview", responses={404: {"model": ErrorBody}})
def preview_recipe(recipe_id: RecipeId, pool: Pool, servings: Servings = 1) -> RecipePreview:
    try:
        with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
            set_json_loads(partial(json.loads, parse_float=Decimal), cursor)
            rows = cursor.execute(
                """
                WITH selected AS MATERIALIZED (
                    SELECT id, name, category, base_portions, cooking_time_minutes, instructions
                    FROM public.recipes
                    WHERE id = %s AND is_active
                )
                SELECT selected.*, need.product_id, product.name AS product_name, product.unit,
                       trim_scale(need.needed) AS required_qty,
                       trim_scale(need.missing) AS missing_qty, need.needs_confirmation,
                       need.items AS batches,
                       round(sum(need.known_cost) OVER (), 2) AS known_cost,
                       round(round(sum(need.known_cost) OVER (), 2) / %s, 2) AS per_portion,
                       (sum(need.unknown_lines) OVER ())::bigint AS unknown_lines
                FROM selected
                CROSS JOIN LATERAL food.preview_recipe(selected.id, %s) AS need
                JOIN public.products AS product ON product.id = need.product_id
                ORDER BY need.product_id
                """,
                (recipe_id, servings, servings),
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
    known_cost = rows[0]["known_cost"]
    unknown_lines = rows[0]["unknown_lines"]
    complete_cost = status != "missing" and unknown_lines == 0
    return RecipePreview(
        **recipe.model_dump(),
        instructions=rows[0]["instructions"],
        servings=servings,
        status=status,
        needs_confirmation=needs_confirmation,
        ingredients=ingredients,
        estimated_total_cost=known_cost if complete_cost else None,
        estimated_per_portion=rows[0]["per_portion"] if complete_cost else None,
        known_cost=known_cost,
        unknown_lines=unknown_lines,
    )
