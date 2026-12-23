"""Job queue + WebSocket event broadcaster.

Execution is in-process (asyncio task running the pipeline in a thread) so the
API stays non-blocking. When REDIS_URL is set, the `redis` package is installed
and a ping succeeds, jobs are also recorded on a Redis list and queue_mode
reports "redis"; otherwise queue_mode is "in-process".
"""
from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import Awaitable, Callable

logger = logging.getLogger(__name__)


class JobQueue:
    def __init__(self, redis_url: str = ""):
        self._redis = None
        self.mode = "in-process"
        if redis_url:
            try:
                import redis as redis_lib

                client = redis_lib.Redis.from_url(redis_url, socket_connect_timeout=2)
                client.ping()
                self._redis = client
                self.mode = "redis"
            except Exception as exc:  # not installed / unreachable -> in-process
                logger.warning("Redis unavailable (%s); using in-process queue", exc)
        self._tasks: dict[str, asyncio.Task] = {}
        self._cancel_flags: dict[str, threading.Event] = {}
        self._subscribers: dict[str, set[asyncio.Queue]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None

    # -- cancellation -----------------------------------------------------
    def cancel_event(self, analysis_id: str) -> threading.Event:
        return self._cancel_flags.setdefault(analysis_id, threading.Event())

    def request_cancel(self, analysis_id: str) -> None:
        self.cancel_event(analysis_id).set()

    def is_cancelled(self, analysis_id: str) -> bool:
        flag = self._cancel_flags.get(analysis_id)
        return bool(flag and flag.is_set())

    def clear_cancel(self, analysis_id: str) -> None:
        self._cancel_flags.pop(analysis_id, None)

    # -- execution --------------------------------------------------------
    def enqueue(self, analysis_id: str, coro_factory: Callable[[], Awaitable[None]]) -> None:
        self._loop = asyncio.get_running_loop()
        self.clear_cancel(analysis_id)
        if self._redis is not None:
            try:
                self._redis.rpush("trafficvision:jobs", analysis_id)
            except Exception as exc:
                logger.warning("Redis enqueue record failed: %s", exc)
        task = asyncio.create_task(coro_factory())
        self._tasks[analysis_id] = task
        task.add_done_callback(lambda _t: self._tasks.pop(analysis_id, None))

    # -- pub/sub for WebSockets -------------------------------------------
    def subscribe(self, analysis_id: str) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=1000)
        self._subscribers.setdefault(analysis_id, set()).add(queue)
        return queue

    def unsubscribe(self, analysis_id: str, queue: asyncio.Queue) -> None:
        subs = self._subscribers.get(analysis_id)
        if subs:
            subs.discard(queue)
            if not subs:
                self._subscribers.pop(analysis_id, None)

    def broadcast(self, analysis_id: str, event: dict) -> None:
        """Thread-safe: pipeline callbacks run in a worker thread."""
        subs = list(self._subscribers.get(analysis_id, ()))
        if not subs:
            return
        loop = self._loop
        for queue in subs:
            def _put(q: asyncio.Queue = queue) -> None:
                if q.full():
                    try:
                        q.get_nowait()  # drop oldest frame event, keep stream live
                    except asyncio.QueueEmpty:
                        pass
                q.put_nowait(event)
            if loop is not None and loop.is_running():
                loop.call_soon_threadsafe(_put)
            else:
                _put()
