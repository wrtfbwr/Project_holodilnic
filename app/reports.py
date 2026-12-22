import re
from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from psycopg.rows import dict_row
from pydantic import BaseModel, Field, field_validator

from app.auth import current_user
from app.catalog import CategoryId, Unit
from app.db import Pool
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination

router = APIRouter(
    prefix="/reports",
    tags=["reports"],
    dependencies=[Depends(current_user)],
    responses={401: {"model": ErrorBody}, 422: {"model": ValidationErrorBody}},
)


class ReportFilters(Pagination):
    date_from: date = Field(description="Начало периода по Москве включительно")
    date_to: date = Field(description="Конец периода по Москве исключительно")
    user_id: int | None = Field(default=None, gt=0, le=2_147_483_647)

    @field_validator("date_from", "date_to", mode="before")
    @classmethod
    def parse_date(cls, value: object) -> date:
        if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError("Expected YYYY-MM-DD")
        return date.fromisoformat(value)

    def query_parameters(self) -> dict[str, object]:
        if self.date_to <= self.date_from:
            raise ApiError(
                422,
                "validation_error",
                "Проверьте период отчёта",
                fields={"date_to": "Конец периода должен быть позже начала"},
            )
        return self.model_dump()


class SpendingFilters(ReportFilters):
    category_id: CategoryId | None = None


class ProductReportFilters(ReportFilters):
    product_id: int | None = Field(default=None, gt=0, le=2_147_483_647)


class ReportPage[T](Page[T]):
    date_from: date
    date_to: date


class SpendingLine(BaseModel):
    day: date
    user_id: int
    display_name: str | None
    category_id: int
    category_name: str
    spent: Decimal


class SpendingReport(ReportPage[SpendingLine]):
    total_spent: Decimal


class ConsumptionLine(BaseModel):
    day: date
    product_id: int
    product_name: str
    unit: Unit
    used_qty: Decimal


@router.get("/spending")
def spending(
    filters: Annotated[SpendingFilters, Query()], pool: Pool
) -> SpendingReport:
    params = filters.query_parameters()
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT day, user_id, category_id, spent
                FROM public.spending_daily
                WHERE day >= %(date_from)s AND day < %(date_to)s
                  AND (%(user_id)s::integer IS NULL OR user_id = %(user_id)s)
                  AND (%(category_id)s::smallint IS NULL OR category_id = %(category_id)s)
            )
            SELECT page.*, category.name AS category_name, member.display_name,
                   summary.total, summary.total_spent
            FROM (
                SELECT count(*) AS total, round(coalesce(sum(spent), 0), 2) AS total_spent
                FROM matching
            ) AS summary
            LEFT JOIN (
                SELECT day, user_id, category_id, spent
                FROM matching
                ORDER BY day DESC, user_id, category_id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.categories AS category ON category.id = page.category_id
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            ORDER BY page.day DESC, page.user_id, page.category_id
            """,
            params,
        ).fetchall()
    return SpendingReport(
        items=[SpendingLine.model_validate(row) for row in rows if row["day"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
        date_from=filters.date_from,
        date_to=filters.date_to,
        total_spent=rows[0]["total_spent"],
    )


@router.get("/consumption")
def consumption(
    filters: Annotated[ProductReportFilters, Query()], pool: Pool
) -> ReportPage[ConsumptionLine]:
    params = filters.query_parameters()
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT day, product_id, name AS product_name, unit,
                       trim_scale(sum(qty)) AS used_qty
                FROM public.usage_daily
                WHERE NOT is_loss
                  AND day >= %(date_from)s AND day < %(date_to)s
                  AND (%(user_id)s::integer IS NULL OR user_id = %(user_id)s)
                  AND (%(product_id)s::integer IS NULL OR product_id = %(product_id)s)
                GROUP BY day, product_id, name, unit
            )
            SELECT page.*, summary.total
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT day, product_id, product_name, unit, used_qty
                FROM matching
                ORDER BY day DESC, product_id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.day DESC, page.product_id
            """,
            params,
        ).fetchall()
    return ReportPage[ConsumptionLine](
        items=[ConsumptionLine.model_validate(row) for row in rows if row["day"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
        date_from=filters.date_from,
        date_to=filters.date_to,
    )
