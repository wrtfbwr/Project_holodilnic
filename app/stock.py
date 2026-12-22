import re
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from psycopg import Error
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


class EntryItem(BaseModel):
    product_id: int = Field(strict=True, gt=0, le=2_147_483_647)
    qty: Quantity
    total_cost: TotalCost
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
