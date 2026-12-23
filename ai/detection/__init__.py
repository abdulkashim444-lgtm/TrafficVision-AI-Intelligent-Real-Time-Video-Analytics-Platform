"""Detection models: demo (synthetic), OpenCV motion (live), YOLO (optional)."""

from .base import Detection, DetectionModel, make_detection
from .demo import DemoDetectionModel
from .factory import MODEL_NAMES, get_detection_model, model_status
from .opencv_motion import OpenCVMotionDetectionModel
from .yolo import YOLODetectionModel

__all__ = [
    "Detection",
    "DetectionModel",
    "make_detection",
    "DemoDetectionModel",
    "OpenCVMotionDetectionModel",
    "YOLODetectionModel",
    "get_detection_model",
    "model_status",
    "MODEL_NAMES",
]
