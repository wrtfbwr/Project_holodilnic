import re
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from psycopg import Connection, Error
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, BeforeValidator, Field, field_validator

from app.auth import CurrentUser, current_user, require_same_origin
from app.catalog import Unit
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination

router = APIRouter(tags=["stock"], responses={401: {"model": ErrorBody}})


def parse_decimal(value: object) -> Decimal:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,14}(?:\.[0-9]{1,3})?", value):
        raise ValueError("Expected a decimal string")
    return Decimal(value)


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


class BatchUsageItem(BaseModel):
    batch_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    qty: Quantity
    expected_remaining: Quantity
    confirm_unknown: bool = Field(default=False, strict=True)


class BatchFields(BaseModel):
    product_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    expires_on: date | None
    comment: str | None = Field(default=None, max_length=300, pattern=r"^[^\x00]*$")

    @field_validator("expires_on", mode="before")
    @classmethod
    def parse_expiry(cls, value: object) -> date | None:
        if value is None:
            return None
        if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError("Expected YYYY-MM-DD or null")
        return date.fromisoformat(value)


class EntryItem(BatchFields):
    qty: Quantity
    total_cost: TotalCost


class BatchUpdate(BatchFields):
    initial_qty: Quantity
    total_cost: TotalCost | None


class BatchDetails(BaseModel):
    batch_id: int
    entry_id: int
    kind: Literal["purchase", "initial", "gift"]
    received_at: datetime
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


class EntryCreate(BaseModel):
    kind: Literal["purchase"]
    items: list[EntryItem] = Field(min_length=1)


class EntryCreated(BaseModel):
    entry_id: int


class FridgeBatch(BaseModel):
    batch_id: int
    product_id: int
    product_name: str
    unit: Unit
    remaining_qty: Decimal
    expires_on: date | None
    expiry_status: Literal["valid", "expired", "unknown"]


class FridgePage(Page[FridgeBatch]):
    as_of_date: date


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


@router.get(
    "/fridge",
    dependencies=[Depends(current_user)],
    responses={422: {"model": ValidationErrorBody}},
)
def list_fridge(pagination: Annotated[Pagination, Query()], pool: Pool) -> FridgePage:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Moscow')::date AS as_of_date,
                   summary.total,
                   page.batch_id, page.product_id, page.name AS product_name, page.unit,
                   trim_scale(page.remaining_qty) AS remaining_qty, page.expires_on,
                   CASE
                       WHEN page.expired THEN 'expired'
                       WHEN page.expired IS FALSE THEN 'valid'
                       ELSE 'unknown'
                   END AS expiry_status
            FROM (SELECT count(*) AS total FROM public.fridge_batches) AS summary
            LEFT JOIN (
                SELECT batch_id, product_id, name, unit, remaining_qty, expires_on, expired
                FROM public.fridge_batches
                ORDER BY expires_on NULLS LAST, batch_id
                LIMIT %s OFFSET %s
            ) AS page ON true
            ORDER BY page.expires_on NULLS LAST, page.batch_id
            """,
            (pagination.limit, pagination.offset),
        ).fetchall()
    return FridgePage(
        items=[FridgeBatch.model_validate(row) for row in rows if row["batch_id"] is not None],
        limit=pagination.limit,
        offset=pagination.offset,
        total=rows[0]["total"],
        as_of_date=rows[0]["as_of_date"],
    )
