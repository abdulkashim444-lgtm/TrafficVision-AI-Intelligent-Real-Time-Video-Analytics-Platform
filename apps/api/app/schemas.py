"""Pydantic request/response schemas."""
from __future__ import annotations

import re
from typing import Literal

from pydantic import AliasChoices, BaseModel, Field, field_validator

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class RegisterIn(BaseModel):
    email: str
    password: str = Field(min_length=8)
    name: str = ""

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Invalid email address")
        return v


class LoginIn(BaseModel):
    email: str
    password: str

    @field_validator("email")
    @classmethod
    def _email(cls, v: str) -> str:
        return v.strip().lower()


class UserOut(BaseModel):
    id: str
    email: str
    name: str
    role: str


class AuthOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


class ZonePoint(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class ZoneIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    type: Literal["rectangle", "polygon", "line"] = "rectangle"
    points: list[ZonePoint] = []
    color: str = "#22c55e"
    rules: dict = {}


class AnalysisCreate(BaseModel):
    name: str = "Untitled analysis"
    mode: Literal["traffic", "people", "safety", "environmental", "custom"] = "traffic"
    source_type: Literal["upload", "url", "camera", "demo"] = "demo"
    video_id: str | None = None
    source_url: str | None = None
    project_id: str | None = None
    model: Literal["opencv-motion", "demo", "yolo"] = "demo"
    confidence_threshold: float = Field(default=0.5, ge=0, le=1)
    inference_fps: float = Field(default=5.0, gt=0, le=60)
    face_blur_enabled: bool = True
    ai_insights_enabled: bool = True
    zones: list[dict] = []


class ChunkedUploadInit(BaseModel):
    """POST /api/v1/videos/upload/init body.

    ``size`` is the total file size in bytes (``size_bytes`` accepted as an
    alias); ``content_type`` is optional and defaults from the extension.
    """
    filename: str = Field(min_length=1, max_length=512)
    size: int = Field(gt=0, validation_alias=AliasChoices("size", "size_bytes"))
    content_type: str | None = None


class FromUrlIn(BaseModel):
    url: str


class ApiKeyCreate(BaseModel):
    name: str = "default"


class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=500)


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
