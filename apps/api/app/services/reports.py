"""On-the-fly report generation: JSON, CSV and a hand-rolled minimal PDF
(no reportlab dependency)."""
from __future__ import annotations

import csv
import io
import json
import textwrap


def report_json(analysis: dict, detections: list[dict], alerts: list[dict]) -> bytes:
    payload = {"analysis": analysis, "detections": detections, "alerts": alerts}
    return json.dumps(payload, indent=2, default=str).encode()


def report_csv(analysis: dict, detections: list[dict], alerts: list[dict]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    summary = analysis.get("summary") or {}
    writer.writerow(["# TrafficVision AI report"])
    writer.writerow(["analysis_id", analysis.get("id", "")])
    writer.writerow(["name", analysis.get("name", "")])
    writer.writerow(["status", analysis.get("status", "")])
    for key in ("total_frames_processed", "duration_seconds", "detection_count",
                "unique_objects", "avg_confidence", "peak_vehicles", "peak_people"):
        if key in summary:
            writer.writerow([key, summary[key]])
    insights = summary.get("ai_insights") or {}
    if insights:
        writer.writerow(["ai_insights_source", insights.get("source", "")])
        writer.writerow(["ai_scene_summary", insights.get("scene_summary", "")])
        for rec in insights.get("recommendations") or []:
            writer.writerow(["ai_recommendation", rec])
    writer.writerow([])
    writer.writerow(["frame_index", "timestamp", "class", "confidence", "track_id",
                     "bbox_x", "bbox_y", "bbox_width", "bbox_height"])
    for d in detections:
        bbox = d.get("bbox") or {}
        writer.writerow([d.get("frame_index"), d.get("timestamp"), d.get("class_name"),
                         d.get("confidence"), d.get("track_id"),
                         bbox.get("x"), bbox.get("y"), bbox.get("width"), bbox.get("height")])
    writer.writerow([])
    writer.writerow(["alert_timestamp", "type", "severity", "zone", "message"])
    for a in alerts:
        writer.writerow([a.get("timestamp"), a.get("type"), a.get("severity"),
                         a.get("zone"), a.get("message")])
    return buf.getvalue().encode()


def _pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def report_pdf(analysis: dict, detections: list[dict], alerts: list[dict]) -> bytes:
    summary = analysis.get("summary") or {}
    lines = [
        "TrafficVision AI - Analysis Report",
        "",
        f"Analysis: {analysis.get('name', '')}",
        f"ID: {analysis.get('id', '')}",
        f"Mode: {analysis.get('mode', '')}   Source: {analysis.get('source_type', '')}",
        f"Model: {analysis.get('model', '')} ({analysis.get('model_mode') or 'n/a'})",
        f"Status: {analysis.get('status', '')}",
        "",
        "Summary",
        f"  Frames processed: {summary.get('total_frames_processed', 'n/a')}",
        f"  Duration (s): {summary.get('duration_seconds', 'n/a')}",
        f"  Detections: {summary.get('detection_count', len(detections))}",
        f"  Unique objects: {summary.get('unique_objects', 'n/a')}",
        f"  Average confidence: {summary.get('avg_confidence', 'n/a')}",
        f"  Peak vehicles: {summary.get('peak_vehicles', 'n/a')}",
        f"  Peak people: {summary.get('peak_people', 'n/a')}",
        f"  Cleanliness: {summary.get('cleanliness', 'n/a')}",
        f"  Counts by class: {summary.get('counts_by_class', {})}",
        "",
    ]
    insights = summary.get("ai_insights") or {}
    if insights:
        lines.append(f"AI Scene Insights ({insights.get('label', 'AI estimate')})")
        for wrapped in textwrap.wrap(str(insights.get("scene_summary", "")), 92):
            lines.append(f"  {wrapped}")
        clean = insights.get("cleanliness") or {}
        if clean:
            lines.append(f"  Cleanliness estimate: {clean.get('score', 'n/a')}/100 "
                         f"({clean.get('status', 'n/a')})")
        for rec in insights.get("recommendations") or []:
            for wrapped in textwrap.wrap(f"- {rec}", 92):
                lines.append(f"  {wrapped}")
        lines.append("")
    lines.append(f"Alerts ({len(alerts)})")
    for a in alerts[:40]:
        lines.append(f"  [{a.get('severity', '')}] t={a.get('timestamp', '')}s "
                     f"{a.get('type', '')}: {a.get('message', '')}")
    if not alerts:
        lines.append("  None")

    # Paginate at 45 lines/page, build a minimal valid PDF with a correct xref.
    pages = [lines[i:i + 45] for i in range(0, max(len(lines), 1), 45)]
    objects: list[bytes] = []

    def add(obj: bytes) -> int:
        objects.append(obj)
        return len(objects)  # 1-based object number

    font_id = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    page_ids: list[int] = []
    content_ids: list[int] = []
    for page_lines in pages:
        text_ops = ["BT /F1 11 Tf 50 790 Td 14 TL"]
        for line in page_lines:
            safe = _pdf_escape(str(line).encode("latin-1", "replace").decode("latin-1"))
            text_ops.append(f"({safe}) Tj T*")
        text_ops.append("ET")
        stream = "\n".join(text_ops).encode("latin-1")
        content_ids.append(add(b"<< /Length " + str(len(stream)).encode()
                               + b" >>\nstream\n" + stream + b"\nendstream"))
        page_ids.append(0)  # placeholder, filled below
    pages_id = len(objects) + len(page_ids) + 1
    for i, content_id in enumerate(content_ids):
        page_ids[i] = add(
            f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 612 842] "
            f"/Contents {content_id} 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> >>".encode()
        )
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    actual_pages_id = add(f"<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>".encode())
    assert actual_pages_id == pages_id
    catalog_id = add(f"<< /Type /Catalog /Pages {pages_id} 0 R >>".encode())

    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for num, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{num} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref_pos = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {len(objects) + 1} /Root {catalog_id} 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n").encode()
    return bytes(out)
