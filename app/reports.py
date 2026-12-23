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


class MonthlySpendingFilters(SpendingFilters):
    def query_parameters(self) -> dict[str, object]:
        params = super().query_parameters()
        fields = {
            name: "Укажите первый день месяца"
            for name in ("date_from", "date_to")
            if getattr(self, name).day != 1
        }
        if fields:
            raise ApiError(
                422, "validation_error", "Проверьте месячный период", fields=fields
            )
        return params


class ProductReportFilters(ReportFilters):
    product_id: int | None = Field(default=None, gt=0, le=2_147_483_647)


class ProductRankingFilters(ProductReportFilters):
    min_events: int = Field(default=1, ge=1, le=2_147_483_647)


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


class MonthlySpendingLine(BaseModel):
    month: date
    user_id: int
    display_name: str | None
    category_id: int
    category_name: str
    spent: Decimal


class MonthlySpendingReport(ReportPage[MonthlySpendingLine]):
    total_spent: Decimal


class ConsumptionLine(BaseModel):
    day: date
    product_id: int
    product_name: str
    unit: Unit
    used_qty: Decimal


class ProductRank(BaseModel):
    product_id: int
    product_name: str
    unit: Unit
    popularity_rank: int
    events: int = Field(description="Число отдельных операций потребления продукта")
    used_qty: Decimal


class LossLine(BaseModel):
    day: date
    user_id: int
    display_name: str | None
    product_id: int
    product_name: str
    unit: Unit
    lost_qty: Decimal
    known_loss: Decimal
    product_known_loss: Decimal = Field(
        description="Известная стоимость потерь продукта за весь отфильтрованный период"
    )
    product_unknown_lines: int = Field(
        description="Число строк без цены для продукта за весь отфильтрованный период"
    )
    unknown_lines: int = Field(description="Количество строк списания без известной стоимости")


class LossReport(ReportPage[LossLine]):
    total_known_loss: Decimal = Field(
        description="Известная стоимость потерь за весь период, округлённая в конце"
    )
    total_unknown_lines: int = Field(description="Количество строк списания без известной стоимости")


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


@router.get("/monthly-spending")
def monthly_spending(
    filters: Annotated[MonthlySpendingFilters, Query()], pool: Pool
) -> MonthlySpendingReport:
    params = filters.query_parameters()
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT month, user_id, category_id, spent
                FROM public.monthly_spending
                WHERE month >= %(date_from)s AND month < %(date_to)s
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
                SELECT month, user_id, category_id, spent
                FROM matching
                ORDER BY month DESC, user_id, category_id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.categories AS category ON category.id = page.category_id
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            ORDER BY page.month DESC, page.user_id, page.category_id
            """,
            params,
        ).fetchall()
    return MonthlySpendingReport(
        items=[MonthlySpendingLine.model_validate(row) for row in rows if row["month"] is not None],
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


@router.get("/product-ranking")
def product_ranking(
    filters: Annotated[ProductRankingFilters, Query()], pool: Pool
) -> ReportPage[ProductRank]:
    params = filters.query_parameters()
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH totals AS (
                SELECT product.id AS product_id, product.name AS product_name, product.unit,
                       count(DISTINCT (movement.kind, coalesce(movement.cooking_id,
                                                              movement.write_off_id))) AS events,
                       trim_scale(-sum(movement.qty_delta)) AS used_qty
                FROM public.stock_movements AS movement
                JOIN public.product_batches AS batch ON batch.id = movement.batch_id
                JOIN public.products AS product ON product.id = batch.product_id
                LEFT JOIN public.write_offs AS write_off ON write_off.id = movement.write_off_id
                LEFT JOIN public.write_off_reasons AS reason ON reason.id = write_off.reason_id
                WHERE (movement.kind = 'cooking' OR (movement.kind = 'write_off' AND NOT reason.is_loss))
                  AND movement.created_at >= (%(date_from)s::timestamp AT TIME ZONE 'Europe/Moscow')
                  AND movement.created_at < (%(date_to)s::timestamp AT TIME ZONE 'Europe/Moscow')
                  AND (%(user_id)s::integer IS NULL OR movement.user_id = %(user_id)s)
                GROUP BY product.id, product.name, product.unit
            ), ranked AS (
                SELECT totals.*, rank() OVER (ORDER BY events DESC) AS popularity_rank
                FROM totals
                WHERE events >= %(min_events)s
            ), matching AS (
                SELECT * FROM ranked
                WHERE %(product_id)s::integer IS NULL OR product_id = %(product_id)s
            )
            SELECT page.*, summary.total
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT * FROM matching
                ORDER BY popularity_rank, product_name, product_id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.popularity_rank, page.product_name, page.product_id
            """,
            params,
        ).fetchall()
    return ReportPage[ProductRank](
        items=[ProductRank.model_validate(row) for row in rows if row["product_id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
        date_from=filters.date_from,
        date_to=filters.date_to,
    )


@router.get("/losses")
def losses(filters: Annotated[ProductReportFilters, Query()], pool: Pool) -> LossReport:
    params = filters.query_parameters()
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT (w.created_at AT TIME ZONE 'Europe/Moscow')::date AS day,
                       w.user_id, batch.product_id, trim_scale(sum(line.qty)) AS lost_qty,
                       coalesce(sum(line.cost_at_use), 0) AS raw_known_loss,
                       count(*) FILTER (WHERE line.cost_at_use IS NULL) AS unknown_lines
                FROM public.write_offs AS w
                JOIN public.write_off_reasons AS reason ON reason.id = w.reason_id
                JOIN public.batch_usage AS line ON line.write_off_id = w.id
                JOIN public.product_batches AS batch ON batch.id = line.batch_id
                WHERE reason.is_loss AND w.cancelled_at IS NULL
                  AND w.created_at >= (%(date_from)s::timestamp AT TIME ZONE 'Europe/Moscow')
                  AND w.created_at < (%(date_to)s::timestamp AT TIME ZONE 'Europe/Moscow')
                  AND (%(user_id)s::integer IS NULL OR w.user_id = %(user_id)s)
                  AND (%(product_id)s::integer IS NULL OR batch.product_id = %(product_id)s)
                GROUP BY 1, 2, 3
            )
            SELECT page.*, member.display_name, product.name AS product_name, product.unit,
                   summary.total, summary.total_known_loss, summary.total_unknown_lines
            FROM (
                SELECT count(*) AS total,
                       round(coalesce(sum(raw_known_loss), 0), 2) AS total_known_loss,
                       coalesce(sum(unknown_lines), 0)::bigint AS total_unknown_lines
                FROM matching
            ) AS summary
            LEFT JOIN (
                SELECT day, user_id, product_id, lost_qty, unknown_lines,
                       round(raw_known_loss, 2) AS known_loss,
                       round(sum(raw_known_loss) OVER product_period, 2) AS product_known_loss,
                       sum(unknown_lines) OVER product_period AS product_unknown_lines
                FROM matching
                WINDOW product_period AS (PARTITION BY product_id)
                ORDER BY day DESC, user_id, product_id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.products AS product ON product.id = page.product_id
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            ORDER BY page.day DESC, page.user_id, page.product_id
            """,
            params,
        ).fetchall()
    return LossReport(
        items=[LossLine.model_validate(row) for row in rows if row["day"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
        date_from=filters.date_from,
        date_to=filters.date_to,
        total_known_loss=rows[0]["total_known_loss"],
        total_unknown_lines=rows[0]["total_unknown_lines"],
    )
