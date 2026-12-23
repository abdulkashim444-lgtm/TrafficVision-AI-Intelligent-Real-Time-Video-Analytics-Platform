"""Privacy face blurring.  Detection only -- NO identity recognition.

Uses OpenCV's Haar cascade when the installed OpenCV build ships one
(``cv2.data.haarcascades`` + ``CascadeClassifier``).  Some builds (e.g.
OpenCV 5.x wheels without the cascade data) lack it; then ``available``
is False and ``detect`` returns ``[]`` rather than pretending.  Blurring
itself always works on caller-supplied boxes.
"""

from __future__ import annotations

import os
from typing import Any

BBox = dict[str, float]


class FaceDetector:
    """Haar-cascade face detector for privacy blurring (no recognition)."""

    def __init__(self) -> None:
        self._cascade: Any = None
        self._cv2: Any = None
        try:
            import cv2

            self._cv2 = cv2
            cascade_cls = getattr(cv2, "CascadeClassifier", None)
            data_dir = getattr(getattr(cv2, "data", None), "haarcascades", "")
            path = os.path.join(data_dir, "haarcascade_frontalface_default.xml") if data_dir else ""
            if cascade_cls is not None and path and os.path.isfile(path):
                cascade = cascade_cls(path)
                if not cascade.empty():
                    self._cascade = cascade
        except Exception:
            self._cascade = None

    @property
    def available(self) -> bool:
        """True only if a usable Haar cascade was actually loaded."""
        return self._cascade is not None

    def detect(self, frame: Any) -> list[BBox]:
        """Return face bboxes in pixels, or [] if unavailable/no frame."""
        if frame is None or not self.available:
            return []
        cv2 = self._cv2
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
        faces = self._cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(24, 24))
        return [
            {"x": float(x), "y": float(y), "width": float(w), "height": float(h)}
            for x, y, w, h in faces
        ]


def blur_faces(frame: Any, boxes: list[BBox]) -> Any:
    """Return a copy of ``frame`` with each box Gaussian-blurred.

    The input frame is never modified.  Boxes are clipped to the frame;
    invalid/empty boxes are skipped.
    """
    if frame is None:
        return None
    import cv2

    result = frame.copy()
    height, width = result.shape[0], result.shape[1]
    for box in boxes or []:
        x1 = max(0, int(box["x"]))
        y1 = max(0, int(box["y"]))
        x2 = min(width, int(box["x"] + box["width"]))
        y2 = min(height, int(box["y"] + box["height"]))
        if x2 <= x1 or y2 <= y1:
            continue
        roi = result[y1:y2, x1:x2]
        # Strong blur: kernel scales with box size, always odd.
        k = max(15, min(99, (min(x2 - x1, y2 - y1) // 2) | 1))
        result[y1:y2, x1:x2] = cv2.GaussianBlur(roi, (k, k), 0)
    return result
