from pydantic import BaseModel, Field


class Pagination(BaseModel):
    limit: int = Field(default=20, ge=1, le=100)
    offset: int = Field(default=0, ge=0, le=2_147_483_647)


class Page[T](BaseModel):
    items: list[T]
    limit: int
    offset: int
    total: int
