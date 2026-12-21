from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from psycopg.errors import ForeignKeyViolation, UniqueViolation
from psycopg.rows import dict_row
from pydantic import BaseModel, Field, StringConstraints

from app.auth import CurrentUser, current_user, require_same_origin
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination

router = APIRouter(tags=["catalog"], responses={401: {"model": ErrorBody}})

Unit = Literal["г", "мл", "шт"]
CategoryId = Annotated[int, Field(gt=0, le=32_767)]
ProductName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[^\x00]+$"
    ),
]


class Category(BaseModel):
    id: int
    name: str


class Product(BaseModel):
    id: int
    name: str
    category_id: int
    unit: Unit


class ProductCreate(BaseModel):
    name: ProductName
    category_id: CategoryId = Field(strict=True)
    unit: Unit


class ProductFilters(Pagination):
    q: str = Field(default="", max_length=128, pattern=r"^[^\x00]*$")
    category_id: CategoryId | None = None


@router.get(
    "/products",
    dependencies=[Depends(current_user)],
    responses={422: {"model": ValidationErrorBody}},
)
def list_products(filters: Annotated[ProductFilters, Query()], pool: Pool) -> Page[Product]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT id, name, category_id, unit
                FROM public.products
                WHERE is_active
                  AND (%(category)s::smallint IS NULL OR category_id = %(category)s)
                  AND strpos(food.product_key(name), food.product_key(%(q)s)) > 0
            )
            SELECT page.*, summary.total
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT id, name, category_id, unit
                FROM matching
                ORDER BY name, id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.name, page.id
            """,
            {
                "category": filters.category_id,
                "q": filters.q,
                "limit": filters.limit,
                "offset": filters.offset,
            },
        ).fetchall()
    return Page[Product](
        items=[Product.model_validate(row) for row in rows if row["id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
    )


@router.get("/categories", dependencies=[Depends(current_user)])
def list_categories(pool: Pool) -> list[Category]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute("SELECT id, name FROM public.categories ORDER BY name, id").fetchall()
    return [Category.model_validate(row) for row in rows]


@router.post(
    "/products",
    status_code=201,
    dependencies=[Depends(require_same_origin)],
    responses={
        403: {"model": ErrorBody},
        409: {"model": ErrorBody},
        422: {"model": ValidationErrorBody},
    },
)
def create_product(body: ProductCreate, pool: Pool, user: CurrentUser) -> Product:
    try:
        with actor_transaction(pool, user.id) as conn, conn.cursor(row_factory=dict_row) as cursor:
            row = cursor.execute(
                """
                INSERT INTO public.products (name, category_id, unit)
                VALUES (%s, %s, %s)
                RETURNING id, name, category_id, unit
                """,
                (body.name, body.category_id, body.unit),
            ).fetchone()
    except UniqueViolation as error:
        if error.diag.constraint_name != "uq_products_name":
            raise
        raise ApiError(409, "product_exists", "Продукт уже есть в каталоге") from error
    except ForeignKeyViolation as error:
        if error.diag.constraint_name != "products_category_id_fkey":
            raise
        raise ApiError(
            422,
            "validation_error",
            "Проверьте данные продукта",
            fields={"category_id": "Категория не найдена"},
        ) from error

    return Product.model_validate(row)
