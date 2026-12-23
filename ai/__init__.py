"""TrafficVision AI computer-vision package.

Detection backends: ``demo`` (synthetic, badged), ``opencv-motion`` (real
MOG2 motion detection with heuristic labels) and optional ``yolo``
(Ultralytics, user-supplied weights).  Density/cleanliness outputs are
heuristics and are labelled ``is_estimate``.  Face handling is blur-only;
there is no identity recognition anywhere in this package.
"""

from .analytics import estimate_cleanliness, traffic_density
from .detection import (
    MODEL_NAMES,
    DemoDetectionModel,
    DetectionModel,
    OpenCVMotionDetectionModel,
    YOLODetectionModel,
    get_detection_model,
    make_detection,
    model_status,
)
from .events import AlertEngine
from .pipeline import PipelineConfig, VideoPipeline
from .privacy import FaceDetector, blur_faces
from .tracking import IoUTracker
from .zones import (
    count_in_zone,
    crossing_direction,
    detection_center_norm,
    detections_in_zone,
    line_crossing,
    point_in_polygon,
    point_in_rect,
    zone_contains_point,
)

__version__ = "0.1.0"

__all__ = [
    "__version__",
    "MODEL_NAMES",
    "AlertEngine",
    "DemoDetectionModel",
    "DetectionModel",
    "FaceDetector",
    "IoUTracker",
    "OpenCVMotionDetectionModel",
    "PipelineConfig",
    "VideoPipeline",
    "YOLODetectionModel",
    "blur_faces",
    "count_in_zone",
    "crossing_direction",
    "detection_center_norm",
    "detections_in_zone",
    "estimate_cleanliness",
    "get_detection_model",
    "line_crossing",
    "make_detection",
    "model_status",
    "point_in_polygon",
    "point_in_rect",
    "traffic_density",
    "zone_contains_point",
]
