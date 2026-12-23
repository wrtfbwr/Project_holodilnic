import os
from collections import OrderedDict
from dataclasses import dataclass
from hashlib import sha256
from secrets import token_urlsafe
from threading import Lock
from time import monotonic
from typing import Annotated
from urllib.parse import urlsplit

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, Request, Response, Security
from fastapi.security import APIKeyCookie
from psycopg import Error
from psycopg.errors import CheckViolation, UniqueViolation
from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    Field,
    SecretStr,
    StringConstraints,
    field_validator,
)

from app.db import Pool
from app.errors import ApiError, ErrorBody, ValidationErrorBody

SESSION_COOKIE = "foodstock_session"
SESSION_SECONDS = 8 * 60 * 60
LOGIN_ATTEMPT_LIMIT = 5
LOGIN_WINDOW_SECONDS = 60
LOGIN_WINDOW_CAPACITY = 1024
password_hasher = PasswordHasher()
router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRateLimiter:
    def __init__(self) -> None:
        self.windows: OrderedDict[tuple[str, str], tuple[float, int]] = OrderedDict()
        self.lock = Lock()

    def reserve(self, client: str, login: str) -> None:
        key = (client, login)
        with self.lock:
            now = monotonic()
            while self.windows:
                expires_at, _ = next(iter(self.windows.values()))
                if expires_at > now:
                    break
                self.windows.popitem(last=False)

            expires_at, attempts = self.windows.get(key, (now + LOGIN_WINDOW_SECONDS, 0))
            if attempts >= LOGIN_ATTEMPT_LIMIT:
                raise ApiError(429, "too_many_login_attempts", "Попробуйте войти через минуту")
            if key not in self.windows and len(self.windows) >= LOGIN_WINDOW_CAPACITY:
                self.windows.popitem(last=False)
            self.windows[key] = (expires_at, attempts + 1)

    def clear(self, client: str, login: str) -> None:
        with self.lock:
            self.windows.pop((client, login), None)


@dataclass(frozen=True)
class AuthSettings:
    origin: str
    secure_cookie: bool
    dummy_password_hash: str
    login_limiter: LoginRateLimiter


def load_auth_settings() -> AuthSettings:
    origin = os.environ.get("APP_ORIGIN", "http://127.0.0.1:8000").rstrip("/")
    try:
        url = urlsplit(origin)
        port = url.port
    except ValueError as error:
        raise RuntimeError("APP_ORIGIN must be an HTTP(S) origin") from error

    if (
        url.scheme not in {"http", "https"}
        or not url.hostname
        or url.username is not None
        or url.path
        or url.query
        or url.fragment
        or port == 0
    ):
        raise RuntimeError("APP_ORIGIN must be an HTTP(S) origin")
    if url.scheme == "http" and url.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("APP_ORIGIN must use HTTPS outside loopback")

    return AuthSettings(
        origin=origin,
        secure_cookie=url.scheme == "https",
        dummy_password_hash=password_hasher.hash(token_urlsafe(32)),
        login_limiter=LoginRateLimiter(),
    )


def trim_spaces(value: object) -> object:
    return value.strip(" ") if isinstance(value, str) else value


def validate_account_text(value: str) -> str:
    if not value.strip():
        raise ValueError("Укажите хотя бы один непробельный символ")
    return value


AccountText = Annotated[
    str,
    BeforeValidator(trim_spaces),
    StringConstraints(min_length=1, pattern=r"^[^\x00]+$"),
    AfterValidator(validate_account_text),
]


class LoginRequest(BaseModel):
    login: Annotated[AccountText, Field(max_length=128)]
    password: Annotated[SecretStr, Field(min_length=1, max_length=128)]

    @field_validator("password")
    @classmethod
    def validate_password_encoding(cls, password: SecretStr) -> SecretStr:
        try:
            password.get_secret_value().encode("utf-8")
        except UnicodeEncodeError as error:
            raise ValueError("Invalid UTF-8 password") from error
        return password


class RegisterRequest(LoginRequest):
    password: Annotated[SecretStr, Field(min_length=15, max_length=128)]
    display_name: Annotated[AccountText, Field(max_length=128)]


class Profile(BaseModel):
    id: int
    display_name: str


SessionCookie = Annotated[
    str | None, Security(APIKeyCookie(name=SESSION_COOKIE, auto_error=False))
]


def require_same_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin is None:
        try:
            referer = urlsplit(request.headers.get("referer", ""))
        except ValueError as error:
            raise ApiError(403, "invalid_origin", "Недопустимый источник запроса") from error
        origin = f"{referer.scheme}://{referer.netloc}"
    if origin != request.app.state.auth.origin:
        raise ApiError(403, "invalid_origin", "Недопустимый источник запроса")


def session_digest(token: str) -> bytes:
    return sha256(token.encode()).digest()


def require_session(token: SessionCookie) -> bytes:
    if not token:
        raise ApiError(401, "session_required", "Войдите в аккаунт")
    return session_digest(token)


SessionDigest = Annotated[bytes, Depends(require_session)]
POST_ERRORS = {403: {"model": ErrorBody}, 422: {"model": ValidationErrorBody}}


@router.post(
    "/register",
    status_code=201,
    dependencies=[Depends(require_same_origin)],
    responses={**POST_ERRORS, 409: {"model": ErrorBody}},
)
def register(body: RegisterRequest, pool: Pool) -> Profile:
    password_hash = password_hasher.hash(body.password.get_secret_value())
    try:
        with pool.connection() as conn:
            (user_id,) = conn.execute(
                "SELECT food.create_user(%s, %s, %s)",
                (body.login, password_hash, body.display_name),
            ).fetchone()
    except UniqueViolation as error:
        if error.diag.constraint_name != "users_login_key":
            raise
        raise ApiError(409, "login_taken", "Логин уже занят") from error
    except CheckViolation as error:
        field = {
            "users_login_check": "login",
            "users_display_name_check": "display_name",
        }.get(error.diag.constraint_name)
        if field is None:
            raise
        raise ApiError(
            422,
            "validation_error",
            "Проверьте введённые данные",
            fields={field: "Укажите хотя бы один непробельный символ"},
        ) from error
    except Error as error:
        if error.sqlstate != "FS422":
            raise
        raise ApiError(
            422,
            "validation_error",
            "Проверьте введённые данные",
            fields={"login": "Этот логин недоступен"},
        ) from error

    return Profile(id=user_id, display_name=body.display_name)


@router.post(
    "/login",
    dependencies=[Depends(require_same_origin)],
    responses={**POST_ERRORS, 401: {"model": ErrorBody}, 429: {"model": ErrorBody}},
)
def login(
    body: LoginRequest, request: Request, response: Response, pool: Pool
) -> Profile:
    settings: AuthSettings = request.app.state.auth
    client = request.client.host if request.client else ""
    settings.login_limiter.reserve(client, body.login)

    with pool.connection() as conn:
        user = conn.execute(
            """
            SELECT account.uid, account.digest, member.display_name
            FROM food.login_record(%s) AS account
            JOIN public.household_members AS member ON member.id = account.uid
            """,
            (body.login,),
        ).fetchone()

    password_hash = user[1] if user else settings.dummy_password_hash
    try:
        password_hasher.verify(password_hash, body.password.get_secret_value())
    except (VerificationError, InvalidHashError) as error:
        raise ApiError(401, "invalid_credentials", "Неверный логин или пароль") from error
    if user is None:
        raise ApiError(401, "invalid_credentials", "Неверный логин или пароль")
    user_id, _, display_name = user
    settings.login_limiter.clear(client, body.login)

    token = token_urlsafe(32)
    cookie = request.cookies.get(SESSION_COOKIE)
    previous_digest = session_digest(cookie) if cookie else None
    with pool.connection() as conn, conn.transaction():
        conn.execute(
            """
            DELETE FROM food.auth_sessions
            WHERE token_digest = %s OR (user_id = %s AND expires_at <= CURRENT_TIMESTAMP)
            """,
            (previous_digest, user_id),
        )
        conn.execute(
            """
            INSERT INTO food.auth_sessions (token_digest, user_id, expires_at)
            VALUES (%s, %s, CURRENT_TIMESTAMP + %s * interval '1 second')
            """,
            (session_digest(token), user_id, SESSION_SECONDS),
        )

    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=SESSION_SECONDS,
        httponly=True,
        secure=settings.secure_cookie,
        samesite="lax",
    )
    return Profile(id=user_id, display_name=display_name)


def current_user(response: Response, pool: Pool, digest: SessionDigest) -> Profile:
    with pool.connection() as conn:
        user = conn.execute(
            """
            SELECT member.id, member.display_name
            FROM food.auth_sessions AS session
            JOIN public.household_members AS member ON member.id = session.user_id
            WHERE session.token_digest = %s AND session.expires_at > CURRENT_TIMESTAMP
            """,
            (digest,),
        ).fetchone()

    if user is None:
        raise ApiError(401, "session_required", "Войдите в аккаунт")
    response.headers["Cache-Control"] = "no-store"
    return Profile(id=user[0], display_name=user[1])


CurrentUser = Annotated[Profile, Depends(current_user)]


@router.get("/me", responses={401: {"model": ErrorBody}})
def me(user: CurrentUser) -> Profile:
    return user


@router.post(
    "/logout",
    status_code=204,
    dependencies=[Depends(require_same_origin)],
    responses={401: {"model": ErrorBody}, 403: {"model": ErrorBody}},
)
def logout(request: Request, response: Response, pool: Pool, digest: SessionDigest) -> None:
    with pool.connection() as conn:
        removed = conn.execute(
            """
            DELETE FROM food.auth_sessions
            WHERE token_digest = %s AND expires_at > CURRENT_TIMESTAMP
            """,
            (digest,),
        ).rowcount

    if not removed:
        raise ApiError(401, "session_required", "Войдите в аккаунт")
    response.headers["Cache-Control"] = "no-store"
    response.delete_cookie(
        SESSION_COOKIE, httponly=True, secure=request.app.state.auth.secure_cookie
    )
