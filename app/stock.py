import re
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from psycopg import Connection, Error, sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, BeforeValidator, Field

from app.auth import CurrentUser, current_user, require_same_origin
from app.catalog import CategoryId, Unit
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination

router = APIRouter(tags=["stock"], responses={401: {"model": ErrorBody}})


def parse_decimal(value: object) -> Decimal:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,14}(?:\.[0-9]{1,3})?", value):
        raise ValueError("Expected a decimal string")
    return Decimal(value)


def parse_optional_date(value: object) -> date | None:
    if value is None:
        return None
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Expected YYYY-MM-DD or null")
    return date.fromisoformat(value)


Quantity = Annotated[
    Decimal,
    Field(gt=0, max_digits=14, decimal_places=3),
    BeforeValidator(parse_decimal, json_schema_input_type=str),
]
TotalCost = Annotated[
    Decimal,
    Field(ge=0, max_digits=14, decimal_places=2),
    BeforeValidator(parse_decimal, json_schema_input_type=str),
]
OptionalDate = Annotated[date | None, BeforeValidator(parse_optional_date)]


class BatchUsageItem(BaseModel):
    batch_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    qty: Quantity
    expected_remaining: Quantity
    confirm_unknown: bool = Field(default=False, strict=True)


class BatchFields(BaseModel):
    product_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    expires_on: OptionalDate
    comment: str | None = Field(default=None, max_length=300, pattern=r"^[^\x00]*$")


class EntryItem(BatchFields):
    qty: Quantity
    total_cost: TotalCost


class BatchUpdate(BatchFields):
    initial_qty: Quantity
    total_cost: TotalCost | None


EntryKind = Literal["purchase", "initial", "gift"]
ExpiryStatus = Literal["valid", "expired", "unknown"]
SortOrder = Literal["asc", "desc"]


class EntryBatch(BaseModel):
    batch_id: int
    product_id: int
    product_name: str
    unit: Unit
    initial_qty: Decimal
    remaining_qty: Decimal
    total_cost: Decimal | None
    expires_on: date | None
    comment: str | None
    can_edit: bool
    can_delete: bool


class BatchDetails(EntryBatch):
    entry_id: int
    kind: EntryKind
    received_at: datetime


class EntryCreate(BaseModel):
    kind: Literal["purchase"]
    items: list[EntryItem] = Field(min_length=1)


class EntryCreated(BaseModel):
    entry_id: int


class EntryEvent(BaseModel):
    entry_id: int
    kind: EntryKind
    received_at: datetime
    user_id: int
    display_name: str
    total_cost: Decimal | None
    items: list[EntryBatch]


class HistoryFilters(Pagination):
    date_from: OptionalDate = Field(default=None, description="Начало периода по Москве включительно")
    date_to: OptionalDate = Field(default=None, description="Конец периода по Москве исключительно")
    user_id: int | None = Field(default=None, gt=0, le=2_147_483_647)

    def query_parameters(self) -> dict[str, object]:
        if self.date_from and self.date_to and self.date_to <= self.date_from:
            raise ApiError(
                422,
                "validation_error",
                "Проверьте период",
                fields={"date_to": "Конец периода должен быть позже начала"},
            )
        return self.model_dump()


class EntryFilters(HistoryFilters):
    kind: EntryKind | None = None
    order: SortOrder = "desc"
    product_id: int | None = Field(
        default=None, gt=0, le=2_147_483_647, description="Поступления, содержащие данный продукт"
    )


class FridgeBatch(BaseModel):
    batch_id: int
    product_id: int
    product_name: str
    unit: Unit
    remaining_qty: Decimal
    expires_on: date | None
    expiry_status: ExpiryStatus


class FridgePage(Page[FridgeBatch]):
    as_of_date: date


class FridgeProduct(BaseModel):
    product_id: int
    product_name: str
    unit: Unit
    remaining_qty: Decimal
    valid_qty: Decimal
    expired_qty: Decimal
    unknown_qty: Decimal
    batch_count: int


class FridgeProductPage(Page[FridgeProduct]):
    """Остатки агрегированы по партиям, прошедшим фильтры запроса."""

    as_of_date: date


class FridgeFilters(Pagination):
    q: str = Field(default="", max_length=128, pattern=r"^[^\x00]*$")
    category_id: CategoryId | None = None
    product_id: int | None = Field(default=None, gt=0, le=2_147_483_647)
    expiry_status: ExpiryStatus | None = None
    expires_by: OptionalDate = Field(default=None, description="Срок годности до указанной даты включительно")


class FridgeProductFilters(FridgeFilters):
    sort: Literal["name", "expiry"] = "name"
    order: SortOrder = "asc"


BatchId = Annotated[int, Path(gt=0, le=2_147_483_647)]
BATCH_ERRORS = {404: {"model": ErrorBody}, 422: {"model": ValidationErrorBody}}


def read_batch(conn: Connection, batch_id: int, user_id: int) -> BatchDetails:
    with conn.cursor(row_factory=dict_row) as cursor:
        row = cursor.execute(
            """
            SELECT b.id AS batch_id, b.entry_id, e.entry_type AS kind, e.received_at,
                   b.product_id, p.name AS product_name, p.unit,
                   trim_scale(b.initial_qty) AS initial_qty,
                   trim_scale(b.remaining_qty) AS remaining_qty,
                   b.total_cost, b.expires_on, b.comment,
                   e.user_id = %(user_id)s AS can_edit,
                   e.user_id = %(user_id)s AND b.initial_qty = b.remaining_qty AS can_delete
            FROM public.product_batches AS b
            JOIN public.stock_entries AS e ON e.id = b.entry_id
            JOIN public.products AS p ON p.id = b.product_id
            WHERE b.id = %(batch_id)s AND b.removed_at IS NULL AND e.removed_at IS NULL
            """,
            {"batch_id": batch_id, "user_id": user_id},
        ).fetchone()
    if row is None:
        raise ApiError(404, "batch_not_found", "Партия не найдена")
    return BatchDetails.model_validate(row)


def require_batch_owner(batch: BatchDetails) -> None:
    if not batch.can_edit:
        raise ApiError(403, "batch_edit_forbidden", "Изменить партию может только её автор")


@router.get("/batches/{batch_id}", responses=BATCH_ERRORS)
def get_batch(batch_id: BatchId, pool: Pool, user: CurrentUser) -> BatchDetails:
    with pool.connection() as conn:
        return read_batch(conn, batch_id, user.id)


@router.put(
    "/batches/{batch_id}",
    dependencies=[Depends(require_same_origin)],
    responses={**BATCH_ERRORS, 403: {"model": ErrorBody}, 409: {"model": ErrorBody}},
)
def update_batch(
    batch_id: BatchId, body: BatchUpdate, pool: Pool, user: CurrentUser
) -> BatchDetails:
    try:
        with actor_transaction(pool, user.id) as conn:
            require_batch_owner(read_batch(conn, batch_id, user.id))
            conn.execute(
                "SELECT food.edit_batch(%s, %s, %s, %s, %s, %s)",
                (
                    batch_id, body.product_id, body.initial_qty,
                    body.total_cost, body.expires_on, body.comment,
                ),
            )
            return read_batch(conn, batch_id, user.id)
    except Error as error:
        if error.sqlstate == "FS409":
            raise ApiError(
                409, "batch_edit_conflict", "Правку нельзя применить к текущему состоянию партии"
            ) from error
        if error.sqlstate == "42501":
            raise ApiError(404, "batch_not_found", "Партия не найдена") from error
        if error.sqlstate == "FS422":
            raise ApiError(
                422,
                "validation_error",
                "Проверьте данные партии",
                fields={"batch": error.diag.message_primary or "Проверьте данные партии"},
            ) from error
        raise


@router.delete(
    "/batches/{batch_id}",
    status_code=204,
    dependencies=[Depends(require_same_origin)],
    responses={**BATCH_ERRORS, 403: {"model": ErrorBody}, 409: {"model": ErrorBody}},
)
def delete_batch(batch_id: BatchId, pool: Pool, user: CurrentUser) -> None:
    try:
        with actor_transaction(pool, user.id) as conn:
            batch = read_batch(conn, batch_id, user.id)
            require_batch_owner(batch)
            conn.execute("SELECT food.remove_entry(%s, %s)", (batch.entry_id, batch_id))
    except Error as error:
        if error.sqlstate == "FS409":
            raise ApiError(
                409, "batch_delete_conflict", "Партия уже использована или недоступна"
            ) from error
        if error.sqlstate == "42501":
            raise ApiError(404, "batch_not_found", "Партия не найдена") from error
        raise


@router.post(
    "/entries",
    status_code=201,
    dependencies=[Depends(require_same_origin)],
    responses={403: {"model": ErrorBody}, 422: {"model": ValidationErrorBody}},
)
def create_entry(body: EntryCreate, pool: Pool, user: CurrentUser) -> EntryCreated:
    items = [item.model_dump(mode="json") for item in body.items]
    try:
        with actor_transaction(pool, user.id) as conn:
            (entry_id,) = conn.execute(
                "SELECT food.register_entry(%s, %s)", (body.kind, Jsonb(items))
            ).fetchone()
    except Error as error:
        if error.sqlstate != "FS422":
            raise
        raise ApiError(
            422,
            "validation_error",
            "Проверьте данные поступления",
            fields={"items": error.diag.message_primary or "Проверьте позиции поступления"},
        ) from error

    return EntryCreated(entry_id=entry_id)


@router.get("/entries", responses={422: {"model": ValidationErrorBody}})
def list_entries(
    filters: Annotated[EntryFilters, Query()], pool: Pool, user: CurrentUser
) -> Page[EntryEvent]:
    params = filters.query_parameters() | {"current_user_id": user.id}
    direction = sql.SQL(filters.order.upper())
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            sql.SQL("""
            WITH matching AS (
                SELECT id AS entry_id, user_id, entry_type AS kind, received_at
                FROM public.stock_entries AS entry
                WHERE removed_at IS NULL
                  AND (%(kind)s::public.entry_type IS NULL OR entry_type = %(kind)s)
                  AND (%(user_id)s::integer IS NULL OR user_id = %(user_id)s)
                  AND (%(date_from)s::date IS NULL OR
                       received_at >= (%(date_from)s::timestamp AT TIME ZONE 'Europe/Moscow'))
                  AND (%(date_to)s::date IS NULL OR
                       received_at < (%(date_to)s::timestamp AT TIME ZONE 'Europe/Moscow'))
                  AND EXISTS (
                      SELECT 1 FROM public.product_batches AS batch
                      WHERE batch.entry_id = entry.id AND batch.removed_at IS NULL
                        AND (%(product_id)s::integer IS NULL OR batch.product_id = %(product_id)s)
                  )
            )
            SELECT page.*, summary.total, member.display_name, positions.items, positions.total_cost
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT entry_id, user_id, kind, received_at
                FROM matching
                ORDER BY received_at {direction}, entry_id {direction}
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            LEFT JOIN LATERAL (
                SELECT jsonb_agg(jsonb_build_object(
                    'batch_id', batch.id, 'product_id', product.id, 'product_name', product.name,
                    'unit', product.unit, 'initial_qty', trim_scale(batch.initial_qty)::text,
                    'remaining_qty', trim_scale(batch.remaining_qty)::text,
                    'total_cost', batch.total_cost::text, 'expires_on', batch.expires_on,
                    'comment', batch.comment, 'can_edit', page.user_id = %(current_user_id)s,
                    'can_delete', page.user_id = %(current_user_id)s AND
                                  batch.initial_qty = batch.remaining_qty
                ) ORDER BY batch.id) AS items,
                CASE WHEN count(*) = count(batch.total_cost) THEN sum(batch.total_cost) END AS total_cost
                FROM public.product_batches AS batch
                JOIN public.products AS product ON product.id = batch.product_id
                WHERE batch.entry_id = page.entry_id AND batch.removed_at IS NULL
            ) AS positions ON true
            ORDER BY page.received_at {direction}, page.entry_id {direction}
            """).format(direction=direction),
            params,
        ).fetchall()
    return Page[EntryEvent](
        items=[EntryEvent.model_validate(row) for row in rows if row["entry_id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
    )


FRIDGE_MATCHING_SQL = """
    WITH batches AS (
        SELECT fridge.batch_id, fridge.product_id, fridge.name AS product_name, fridge.unit,
               fridge.remaining_qty, fridge.expires_on,
               CASE
                   WHEN fridge.expired THEN 'expired'
                   WHEN fridge.expired IS FALSE THEN 'valid'
                   ELSE 'unknown'
               END AS expiry_status
        FROM public.fridge_batches AS fridge
        JOIN public.products AS product ON product.id = fridge.product_id
        WHERE (%(category_id)s::smallint IS NULL OR product.category_id = %(category_id)s)
          AND (%(product_id)s::integer IS NULL OR fridge.product_id = %(product_id)s)
          AND strpos(food.product_key(fridge.name), food.product_key(%(q)s)) > 0
          AND (%(expires_by)s::date IS NULL OR fridge.expires_on <= %(expires_by)s)
    ), matching AS (
        SELECT * FROM batches
        WHERE (%(expiry_status)s::text IS NULL OR expiry_status = %(expiry_status)s)
    )
"""


@router.get(
    "/fridge",
    dependencies=[Depends(current_user)],
    responses={422: {"model": ValidationErrorBody}},
)
def list_fridge(filters: Annotated[FridgeFilters, Query()], pool: Pool) -> FridgePage:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            FRIDGE_MATCHING_SQL + """
            SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date AS as_of_date,
                   summary.total,
                   page.batch_id, page.product_id, page.product_name, page.unit,
                   trim_scale(page.remaining_qty) AS remaining_qty, page.expires_on, page.expiry_status
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT batch_id, product_id, product_name, unit, remaining_qty, expires_on, expiry_status
                FROM matching
                ORDER BY expires_on NULLS LAST, batch_id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.expires_on NULLS LAST, page.batch_id
            """,
            filters.model_dump(),
        ).fetchall()
    return FridgePage(
        items=[FridgeBatch.model_validate(row) for row in rows if row["batch_id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
        as_of_date=rows[0]["as_of_date"],
    )


@router.get(
    "/fridge/products",
    dependencies=[Depends(current_user)],
    responses={422: {"model": ValidationErrorBody}},
)
def list_fridge_products(
    filters: Annotated[FridgeProductFilters, Query()], pool: Pool
) -> FridgeProductPage:
    column = "next_expiry" if filters.sort == "expiry" else "product_name"
    direction = sql.SQL(filters.order.upper())
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            sql.SQL(FRIDGE_MATCHING_SQL + """, grouped AS (
                SELECT product_id, product_name, unit, count(*) AS batch_count,
                       min(expires_on) AS next_expiry,
                       trim_scale(sum(remaining_qty)) AS remaining_qty,
                       trim_scale(coalesce(sum(remaining_qty) FILTER (WHERE expiry_status = 'valid'), 0))
                           AS valid_qty,
                       trim_scale(coalesce(sum(remaining_qty) FILTER (WHERE expiry_status = 'expired'), 0))
                           AS expired_qty,
                       trim_scale(coalesce(sum(remaining_qty) FILTER (WHERE expiry_status = 'unknown'), 0))
                           AS unknown_qty
                FROM matching
                GROUP BY product_id, product_name, unit
            )
            SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date AS as_of_date,
                   summary.total, page.*
            FROM (SELECT count(*) AS total FROM grouped) AS summary
            LEFT JOIN (
                SELECT * FROM grouped
                ORDER BY {column} {direction} NULLS LAST, product_id
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            ORDER BY page.{column} {direction} NULLS LAST, page.product_id
            """).format(column=sql.Identifier(column), direction=direction),
            filters.model_dump(),
        ).fetchall()
    return FridgeProductPage(
        items=[FridgeProduct.model_validate(row) for row in rows if row["product_id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
        total=rows[0]["total"],
        as_of_date=rows[0]["as_of_date"],
    )
