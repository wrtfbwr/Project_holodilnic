from datetime import datetime
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query
from psycopg import Error
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from app.auth import CurrentUser, current_user, require_same_origin
from app.catalog import Unit
from app.db import Pool, actor_transaction
from app.errors import ApiError, ErrorBody, ValidationErrorBody
from app.pagination import Page, Pagination
from app.stock import BatchUsageItem

router = APIRouter(tags=["write-offs"], responses={401: {"model": ErrorBody}})


class WriteOffReason(BaseModel):
    id: int
    name: str
    is_loss: bool


class WriteOffCreate(BaseModel):
    reason_id: int = Field(strict=True, gt=0, le=32_767)
    items: list[BatchUsageItem] = Field(min_length=1)
    comment: str | None = Field(default=None, max_length=300, pattern=r"^[^\x00]*$")


class WriteOffCreated(BaseModel):
    write_off_id: int


class WrittenOffItem(BaseModel):
    batch_id: int
    product_id: int
    product_name: str
    unit: Unit
    qty: Decimal


class WriteOffEvent(BaseModel):
    write_off_id: int
    reason_id: int
    reason_name: str
    is_loss: bool
    comment: str | None
    items: list[WrittenOffItem]
    user_id: int
    display_name: str | None
    created_at: datetime
    cancelled_at: datetime | None
    can_cancel: bool


@router.get("/write-off-reasons", dependencies=[Depends(current_user)])
def list_reasons(pool: Pool) -> list[WriteOffReason]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            "SELECT id, name, is_loss FROM public.write_off_reasons ORDER BY id"
        ).fetchall()
    return [WriteOffReason.model_validate(row) for row in rows]


@router.post(
    "/write-offs",
    status_code=201,
    dependencies=[Depends(require_same_origin)],
    responses={
        403: {"model": ErrorBody},
        409: {"model": ErrorBody},
        422: {"model": ValidationErrorBody},
    },
)
def create_write_off(body: WriteOffCreate, pool: Pool, user: CurrentUser) -> WriteOffCreated:
    items = [item.model_dump(mode="json") for item in body.items]
    try:
        with actor_transaction(pool, user.id) as conn:
            (write_off_id,) = conn.execute(
                """
                SELECT (food.write_off_many(%s, %s, %s, %s)->>'write_off_id')::integer
                """,
                (user.id, body.reason_id, Jsonb(items), body.comment),
            ).fetchone()
    except Error as error:
        if error.sqlstate == "FS409":
            raise ApiError(
                409, "write_off_conflict", "Условия списания изменились. Обновите холодильник"
            ) from error
        if error.sqlstate == "FS422":
            raise ApiError(
                422,
                "validation_error",
                "Проверьте данные списания",
                fields={"items": error.diag.message_primary or "Проверьте причину и партии"},
            ) from error
        raise

    return WriteOffCreated(write_off_id=write_off_id)


@router.get("/write-offs", responses={422: {"model": ValidationErrorBody}})
def list_write_offs(
    pagination: Annotated[Pagination, Query()], pool: Pool, user: CurrentUser
) -> Page[WriteOffEvent]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            SELECT page.*, summary.total, reason.name AS reason_name, reason.is_loss,
                   member.display_name, usage.items,
                   page.user_id = %(user_id)s AND page.cancelled_at IS NULL AS can_cancel
            FROM (SELECT count(*) AS total FROM public.write_offs) AS summary
            LEFT JOIN (
                SELECT id AS write_off_id, user_id, reason_id, comment, created_at, cancelled_at
                FROM public.write_offs
                ORDER BY created_at DESC, id DESC
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.write_off_reasons AS reason ON reason.id = page.reason_id
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            LEFT JOIN LATERAL (
                SELECT coalesce(jsonb_agg(jsonb_build_object(
                    'batch_id', batch.id, 'product_id', product.id, 'product_name', product.name,
                    'unit', product.unit, 'qty', trim_scale(line.qty)::text
                ) ORDER BY batch.id), '[]'::jsonb) AS items
                FROM public.batch_usage AS line
                JOIN public.product_batches AS batch ON batch.id = line.batch_id
                JOIN public.products AS product ON product.id = batch.product_id
                WHERE line.write_off_id = page.write_off_id
            ) AS usage ON true
            ORDER BY page.created_at DESC, page.write_off_id DESC
            """,
            {"user_id": user.id, "limit": pagination.limit, "offset": pagination.offset},
        ).fetchall()
    return Page[WriteOffEvent](
        items=[WriteOffEvent.model_validate(row) for row in rows if row["write_off_id"] is not None],
        limit=pagination.limit,
        offset=pagination.offset,
        total=rows[0]["total"],
    )


@router.post(
    "/write-offs/{write_off_id}/cancel",
    status_code=204,
    dependencies=[Depends(require_same_origin)],
    responses={
        403: {"model": ErrorBody},
        409: {"model": ErrorBody},
        422: {"model": ValidationErrorBody},
    },
)
def cancel_write_off(
    write_off_id: Annotated[int, Path(gt=0, le=2_147_483_647)], pool: Pool, user: CurrentUser
) -> None:
    try:
        with actor_transaction(pool, user.id) as conn:
            conn.execute("SELECT food.cancel_write_off(%s, %s)", (user.id, write_off_id))
    except Error as error:
        if error.sqlstate == "42501":
            raise ApiError(
                403, "cancellation_forbidden", "Отменить списание может только его автор"
            ) from error
        if error.sqlstate == "FS409":
            raise ApiError(409, "write_off_already_cancelled", "Списание уже отменено") from error
        raise
