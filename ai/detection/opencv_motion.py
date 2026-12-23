"""Real OpenCV motion detection via MOG2 background subtraction.

Honest scope: this detects *moving blobs* in actual frames (background
subtraction + morphology + contours) and labels each blob with a size /
aspect-ratio heuristic (car / truck / motorcycle / person / vehicle).
It is NOT semantic object detection like YOLO: a stationary car fades into
the background, shadows and camera shake can create blobs, and the class
label is a guess from geometry only.  Confidence reflects contour
solidity/extent, not class probability.
"""

from __future__ import annotations

from .base import Detection, DetectionModel, Frame, make_detection


def _classify(width: float, height: float, frame_w: int, frame_h: int) -> str:
    """Geometry-only heuristic label for a motion blob."""
    if height <= 0 or width <= 0:
        return "vehicle"
    aspect = width / height
    rel_w = width / max(1, frame_w)
    rel_area = (width * height) / max(1, frame_w * frame_h)
    if aspect < 0.65:
        return "person"  # tall and narrow
    if rel_w > 0.28 or rel_area > 0.08:
        return "truck"  # very large blob
    if rel_w < 0.08 and height / max(1, frame_h) < 0.12:
        return "motorcycle"  # small blob
    if aspect >= 1.3:
        return "car"  # wide, vehicle-sized
    return "vehicle"


class OpenCVMotionDetectionModel(DetectionModel):
    """MOG2 background-subtraction motion detector (stateful across frames).

    The subtractor needs a few frames to learn the background, so the first
    frames of a stream typically return few/no detections.
    """

    name = "opencv-motion"
    mode = "live"

    def __init__(
        self,
        min_area: float = 800,
        history: int = 200,
        var_threshold: float = 40,
        confidence_threshold: float = 0.5,
    ) -> None:
        import cv2  # local import: importing the package must not require cv2

        self._cv2 = cv2
        self.min_area = float(min_area)
        self.confidence_threshold = float(confidence_threshold)
        self._subtractor = cv2.createBackgroundSubtractorMOG2(
            history=int(history),
            varThreshold=float(var_threshold),
            detectShadows=True,
        )
        self._open_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        self._close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))

    def predict(
        self,
        frame: Frame,
        timestamp: float = 0.0,
        frame_index: int = 0,
    ) -> list[Detection]:
        if frame is None:
            return []
        cv2 = self._cv2
        frame_h, frame_w = int(frame.shape[0]), int(frame.shape[1])

        mask = self._subtractor.apply(frame)
        # MOG2 marks shadows as 127; keep only definite foreground (255).
        _, mask = cv2.threshold(mask, 200, 255, cv2.THRESH_BINARY)
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, self._open_kernel)
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, self._close_kernel)

        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        detections: list[Detection] = []
        for contour in contours:
            area = float(cv2.contourArea(contour))
            if area < self.min_area:
                continue
            x, y, w, h = cv2.boundingRect(contour)
            if w <= 0 or h <= 0:
                continue
            hull_area = float(cv2.contourArea(cv2.convexHull(contour))) or area
            solidity = min(1.0, area / hull_area)
            extent = min(1.0, area / float(w * h))
            # Blob-quality score, deliberately capped below 1: this is not a
            # semantic class probability.
            confidence = 0.45 + 0.30 * solidity + 0.20 * extent
            confidence = min(0.95, confidence)
            if confidence < self.confidence_threshold:
                continue
            detections.append(
                make_detection(
                    _classify(w, h, frame_w, frame_h),
                    confidence,
                    x,
                    y,
                    w,
                    h,
                    timestamp=timestamp,
                    frame_index=frame_index,
                )
            )
        detections.sort(key=lambda d: d["bbox"]["width"] * d["bbox"]["height"], reverse=True)
        return detections
