"""Engine / session factory. One Database object per app instance (test isolation).

PostgreSQL (persistent deployments): the psycopg driver is a core dependency
and postgres:// URLs are normalised in core.config, so a provider-issued
DATABASE_URL works verbatim. Pool sizing is serverless-friendly (small pool,
pre-ping, periodic recycle) so many short-lived function instances do not
exhaust a hosted Postgres connection limit; use the provider's pooled
connection string (e.g. Neon/Supabase pooler) when available.
"""
from __future__ import annotations

from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from ..core.config import Settings
from .models import Base


class Database:
    def __init__(self, settings: Settings):
        url = settings.database_url
        is_sqlite = url.startswith("sqlite")
        connect_args = {"check_same_thread": False} if is_sqlite else {"connect_timeout": 10}
        if url.startswith("sqlite:///") and ":memory:" not in url:
            Path(url[len("sqlite:///"):]).parent.mkdir(parents=True, exist_ok=True)
        engine_kwargs: dict = {"connect_args": connect_args, "pool_pre_ping": True}
        if not is_sqlite:
            # Serverless: each instance keeps only a couple of connections,
            # and recycled/pre-pinged connections survive provider failovers
            # and idle-connection drops.
            engine_kwargs.update(pool_size=2, max_overflow=2, pool_recycle=300,
                                 pool_timeout=10)
        self.engine = create_engine(url, **engine_kwargs)
        if url.startswith("sqlite"):
            @event.listens_for(self.engine, "connect")
            def _fk(dbapi_conn, _):  # noqa: ANN001
                cur = dbapi_conn.cursor()
                cur.execute("PRAGMA foreign_keys=ON")
                cur.execute("PRAGMA journal_mode=WAL")
                cur.close()
        self.SessionLocal = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)

    def create_all(self) -> None:
        Base.metadata.create_all(self.engine)

    def session(self):
        return self.SessionLocal()
