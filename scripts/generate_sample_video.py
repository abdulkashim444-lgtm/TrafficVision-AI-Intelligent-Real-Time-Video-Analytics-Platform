#!/usr/bin/env python3
"""Generate a deterministic synthetic traffic sample video with OpenCV.

Draws a road with lane markings, moving vehicles (body, windows, wheels)
and pedestrians.  This is synthetic demo footage -- useful for exercising
the motion-detection pipeline without a real camera recording.

Usage:
    python scripts/generate_sample_video.py [--output data/sample-traffic.mp4]
        [--seconds 8] [--fps 15] [--width 640] [--height 360]

If the MP4 codec is unavailable, falls back to an .avi file next to the
requested output and prints the actual path written.
"""

from __future__ import annotations

import argparse
import os
import sys


def draw_frame(frame_index: int, width: int, height: int):
    """Render one deterministic synthetic traffic frame (BGR numpy array)."""
    import cv2
    import numpy as np

    frame = np.zeros((height, width, 3), dtype=np.uint8)
    horizon = int(height * 0.42)
    frame[:horizon] = (110, 85, 60)  # sky / buildings band
    frame[horizon:] = (48, 48, 48)  # asphalt
    # Buildings silhouettes.
    for i, bw in enumerate((70, 50, 90, 60, 80, 55)):
        x = (i * 137) % max(1, width - bw)
        bh = int(height * (0.18 + 0.05 * (i % 3)))
        cv2.rectangle(frame, (x, horizon - bh), (x + bw, horizon), (80, 65, 55), -1)
    # Lane markings scrolling with time.
    for lane_y in (0.56, 0.70, 0.84):
        y = int(height * lane_y)
        offset = (frame_index * 6) % 80
        for x in range(-80 + offset, width, 80):
            cv2.rectangle(frame, (x, y), (x + 42, y + max(2, height // 90)), (225, 225, 225), -1)
    # Sidewalk.
    cv2.rectangle(frame, (0, int(height * 0.93)), (width, height), (95, 95, 95), -1)

    vehicles = [
        # lane_y, w, h, speed px/frame, phase, body colour (BGR)
        (0.52, 96, 44, 7, 0, (35, 35, 205)),
        (0.65, 118, 52, 5, 270, (205, 125, 35)),
        (0.78, 86, 40, 9, 130, (45, 185, 65)),
        (0.60, 150, 60, 4, 430, (185, 185, 185)),
        (0.72, 60, 34, 11, 60, (200, 60, 180)),
    ]
    scale = width / 640.0
    for lane_y, w, h, speed, phase, colour in vehicles:
        w, h = int(w * scale), int(h * height / 360.0)
        x = int((phase + frame_index * speed * scale) % (width + w)) - w
        y = int(height * lane_y)
        cv2.rectangle(frame, (x, y), (x + w, y + h), colour, -1)  # body
        cv2.rectangle(  # windows
            frame, (x + w // 5, y + max(2, h // 8)), (x + 4 * w // 5, y + h // 2), (235, 225, 185), -1
        )
        for wx in (x + w // 6, x + 5 * w // 6):  # wheels
            cv2.circle(frame, (wx, y + h), max(4, h // 6), (12, 12, 12), -1)
            cv2.circle(frame, (wx, y + h), max(2, h // 12), (160, 160, 160), -1)

    # Pedestrians on the sidewalk, walking in opposite directions.
    for phase, speed, colour in ((40, 3, (60, 60, 170)), (420, -2, (170, 120, 40))):
        px = int((phase + frame_index * speed * scale) % width)
        py = int(height * 0.965)
        leg_swing = 6 if (frame_index // 4) % 2 else -6
        cv2.circle(frame, (px, py - 34), 8, (185, 205, 235), -1)  # head
        cv2.line(frame, (px, py - 26), (px, py - 8), colour, 5)  # torso
        cv2.line(frame, (px, py - 8), (px + leg_swing, py), (40, 40, 40), 4)  # legs
        cv2.line(frame, (px, py - 8), (px - leg_swing, py), (40, 40, 40), 4)
    return frame


def generate(output: str, seconds: float = 8, fps: int = 15, width: int = 640, height: int = 360) -> str:
    """Write the sample video; return the actual path written."""
    import cv2

    directory = os.path.dirname(os.path.abspath(output))
    os.makedirs(directory, exist_ok=True)
    total_frames = max(1, int(seconds * fps))

    candidates = [(output, "mp4v")]
    if not output.lower().endswith(".avi"):
        candidates.append((os.path.splitext(output)[0] + ".avi", "XVID"))

    for path, codec in candidates:
        writer = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*codec), fps, (width, height))
        if not writer.isOpened():
            writer.release()
            continue
        try:
            for index in range(total_frames):
                writer.write(draw_frame(index, width, height))
        finally:
            writer.release()
        if os.path.isfile(path) and os.path.getsize(path) > 0:
            return path
    raise RuntimeError(f"Could not write sample video to {output} (no usable codec)")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", default="data/sample-traffic.mp4")
    parser.add_argument("--seconds", type=float, default=8)
    parser.add_argument("--fps", type=int, default=15)
    parser.add_argument("--width", type=int, default=640)
    parser.add_argument("--height", type=int, default=360)
    args = parser.parse_args(argv)
    path = generate(args.output, args.seconds, args.fps, args.width, args.height)
    print(f"Wrote {path} ({os.path.getsize(path)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
