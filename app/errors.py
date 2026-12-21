from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel


class ErrorBody(BaseModel):
    code: str
    message: str


class ValidationErrorBody(ErrorBody):
    fields: dict[str, str]


class ApiError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        fields: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.body = (
            ErrorBody(code=code, message=message)
            if fields is None
            else ValidationErrorBody(code=code, message=message, fields=fields)
        )


async def api_error_response(_: Request, error: ApiError) -> JSONResponse:
    return JSONResponse(
        status_code=error.status_code,
        content=error.body.model_dump(),
        headers={"Cache-Control": "no-store"},
    )


async def validation_error_response(
    _: Request, error: RequestValidationError
) -> JSONResponse:
    fields = {}
    for issue in error.errors():
        kind = issue["type"]
        field = ".".join(str(part) for part in issue["loc"][1:]) or "body"
        context = issue.get("ctx", {})
        if kind == "json_invalid":
            fields["body"] = "Некорректный JSON"
        elif kind == "missing":
            fields[field] = "Обязательное поле"
        elif kind == "too_short" and context.get("field_type") == "List":
            fields[field] = f"Минимальное число позиций — {context['min_length']}"
        elif kind in {"string_too_short", "too_short"}:
            fields[field] = f"Минимум {context['min_length']} символов"
        elif kind in {"string_too_long", "too_long"}:
            fields[field] = f"Максимум {context['max_length']} символов"
        elif kind == "greater_than":
            fields[field] = f"Значение должно быть больше {context['gt']}"
        else:
            fields[field] = "Некорректное значение"

    body = ValidationErrorBody(
        code="validation_error", message="Проверьте введённые данные", fields=fields
    )
    return JSONResponse(status_code=422, content=body.model_dump())
