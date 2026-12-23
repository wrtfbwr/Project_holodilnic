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
from app.pagination import Page
from app.stock import BatchUsageItem, HistoryFilters

router = APIRouter(tags=["write-offs"], responses={401: {"model": ErrorBody}})


class WriteOffReason(BaseModel):
    id: int
    name: str
    is_loss: bool


class WriteOffItem(BatchUsageItem):
    expected_product_id: int = Field(strict=True, gt=0, le=2_147_483_647)


class WriteOffCreate(BaseModel):
    reason_id: int = Field(strict=True, gt=0, le=32_767)
    items: list[WriteOffItem] = Field(min_length=1)
    comment: str | None = Field(default=None, max_length=300, pattern=r"^[^\x00]*$")


class WriteOffCosts(BaseModel):
    total_cost: Decimal | None
    known_cost: Decimal | None
    unknown_lines: int | None
    loss: Decimal | None


class WriteOffCreated(WriteOffCosts):
    write_off_id: int
    known_cost: Decimal
    unknown_lines: int


class WrittenOffItem(BaseModel):
    batch_id: int
    product_id: int
    product_name: str
    unit: Unit
    qty: Decimal


class WriteOffEvent(WriteOffCosts):
    """Стоимость отменённого списания передаётся как null."""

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


class WriteOffFilters(HistoryFilters):
    reason_id: int | None = Field(default=None, gt=0, le=32_767)
    product_id: int | None = Field(default=None, gt=0, le=2_147_483_647)
    cancelled: bool | None = None
    is_loss: bool | None = None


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
        with actor_transaction(pool, user.id) as conn, conn.cursor(row_factory=dict_row) as cursor:
            event = cursor.execute(
                """
                SELECT (food.write_off_many(%s, %s, %s, %s)->>'write_off_id')::integer AS write_off_id
                """,
                (user.id, body.reason_id, Jsonb(items), body.comment),
            ).fetchone()
            row = cursor.execute(
                """
                SELECT id AS write_off_id, total_cost, known_cost, unknown_lines, loss
                FROM public.active_write_offs WHERE id = %s
                """,
                (event["write_off_id"],),
            ).fetchone()
            return WriteOffCreated.model_validate(row)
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


@router.get("/write-offs", responses={422: {"model": ValidationErrorBody}})
def list_write_offs(
    filters: Annotated[WriteOffFilters, Query()], pool: Pool, user: CurrentUser
) -> Page[WriteOffEvent]:
    params = filters.query_parameters() | {"current_user_id": user.id}
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cursor:
        rows = cursor.execute(
            """
            WITH matching AS (
                SELECT operation.id AS write_off_id, operation.user_id, operation.reason_id,
                       operation.comment, operation.created_at, operation.cancelled_at,
                       reason.name AS reason_name, reason.is_loss
                FROM public.write_offs AS operation
                JOIN public.write_off_reasons AS reason ON reason.id = operation.reason_id
                WHERE (%(user_id)s::integer IS NULL OR operation.user_id = %(user_id)s)
                  AND (%(reason_id)s::smallint IS NULL OR operation.reason_id = %(reason_id)s)
                  AND (%(is_loss)s::boolean IS NULL OR reason.is_loss = %(is_loss)s)
                  AND (%(cancelled)s::boolean IS NULL OR
                       (operation.cancelled_at IS NOT NULL) = %(cancelled)s)
                  AND (%(date_from)s::date IS NULL OR
                       operation.created_at >= (%(date_from)s::timestamp AT TIME ZONE 'Europe/Moscow'))
                  AND (%(date_to)s::date IS NULL OR
                       operation.created_at < (%(date_to)s::timestamp AT TIME ZONE 'Europe/Moscow'))
                  AND (%(product_id)s::integer IS NULL OR EXISTS (
                      SELECT 1 FROM public.batch_usage AS line
                      JOIN public.product_batches AS batch ON batch.id = line.batch_id
                      WHERE line.write_off_id = operation.id AND batch.product_id = %(product_id)s
                  ))
            )
            SELECT page.*, summary.total, member.display_name, usage.items,
                   costs.total_cost, costs.known_cost, costs.unknown_lines, costs.loss,
                   page.user_id = %(current_user_id)s AND page.cancelled_at IS NULL AS can_cancel
            FROM (SELECT count(*) AS total FROM matching) AS summary
            LEFT JOIN (
                SELECT * FROM matching
                ORDER BY created_at DESC, write_off_id DESC
                LIMIT %(limit)s OFFSET %(offset)s
            ) AS page ON true
            LEFT JOIN public.household_members AS member ON member.id = page.user_id
            LEFT JOIN public.active_write_offs AS costs ON costs.id = page.write_off_id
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
            params,
        ).fetchall()
    return Page[WriteOffEvent](
        items=[WriteOffEvent.model_validate(row) for row in rows if row["write_off_id"] is not None],
        limit=filters.limit,
        offset=filters.offset,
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
