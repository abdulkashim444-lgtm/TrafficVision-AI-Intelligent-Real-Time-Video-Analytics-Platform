export type Role = string;
export interface User { id: string; email: string; name: string; role: Role }
export interface AuthResponse { access_token: string; token_type: string; user: User }
export interface GeminiStatus { configured: boolean; status: string; model?: string; note?: string }
export interface Health { status: string; version?: string; ai_available?: boolean; models?: unknown; database?: unknown; queue_mode?: string; storage?: unknown; gemini?: GeminiStatus; persistence?: 'persistent' | 'ephemeral-demo' | string; [k: string]: unknown }
export interface AiInsights {
  source: 'gemini' | 'fallback' | string; model?: string | null; is_estimate?: boolean;
  label?: string; scene_summary: string;
  cleanliness?: { score?: number | null; status?: string; litter_observations?: string; is_estimate?: boolean };
  safety_observations?: string; recommendations?: string[]; keyframes_used?: number;
  fallback_reason?: string; generated_at?: string;
}
export interface VideoItem { id: string; filename: string; size_bytes?: number; content_type?: string; duration_seconds?: number; width?: number; height?: number; fps?: number; created_at?: string }
export type AnalysisMode = 'traffic' | 'people' | 'safety' | 'environmental' | 'custom';
export type SourceType = 'upload' | 'url' | 'camera' | 'demo';
export type ModelKind = 'opencv-motion' | 'demo' | 'yolo';
export type AnalysisStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export interface ZonePoint { x: number; y: number }
export interface ZoneRules { vehicle_count_gt?: number; person_detected?: boolean; [k: string]: unknown }
export interface Zone { id?: string; name: string; type: 'rectangle' | 'polygon' | 'line'; points: ZonePoint[]; color: string; rules: ZoneRules; created_at?: string }
export interface Cleanliness { score: number; status?: string; [k: string]: unknown }
export interface Summary {
  total_frames_processed?: number; duration_seconds?: number; detection_count?: number;
  unique_objects?: number; counts_by_class?: Record<string, number>; avg_confidence?: number;
  peak_vehicles?: number; peak_people?: number; alerts?: number;
  density_timeline?: Array<{ t?: number; timestamp?: string; value?: number; density?: number; vehicles?: number; people?: number }>;
  model?: { name?: string; mode?: string }; cleanliness?: Cleanliness; ai_insights?: AiInsights; [k: string]: unknown;
}
export interface Analysis {
  id: string; name: string; mode: AnalysisMode; source_type: SourceType; video_id?: string | null;
  source_url?: string | null; model: ModelKind | string; model_mode?: string; status: AnalysisStatus;
  confidence_threshold?: number; inference_fps?: number; face_blur_enabled?: boolean; ai_insights_enabled?: boolean;
  zones?: Zone[]; summary?: Summary | null; error?: string | null; created_at?: string; updated_at?: string;
  duration_seconds?: number; [k: string]: unknown;
}
export interface BBox { x: number; y: number; width: number; height: number }
export interface Detection { class: string; confidence: number; bbox: BBox; track_id?: number | string; timestamp?: number | string; frame_index?: number; speed_kmh?: number | null; overspeed?: boolean }
export interface AlertItem {
  id?: string; type: string; severity: 'low' | 'medium' | 'high' | 'critical' | string;
  timestamp?: string | number; zone?: string; message?: string; reason?: string;
  detected?: unknown; threshold?: unknown; confidence?: number; analysis_id?: string; [k: string]: unknown;
}
export interface FrameMetrics {
  fps?: number; latency_ms?: number; objects?: number; people?: number; vehicles?: number;
  density?: { level: string; score: number }; avg_confidence?: number; cleanliness?: Cleanliness;
}
export interface WsEvent {
  type: string; frame_index?: number; timestamp?: number | string; frame_width?: number; frame_height?: number;
  detections?: Detection[]; faces?: BBox[]; metrics?: FrameMetrics; alert?: AlertItem; summary?: Summary; message?: string;
}
export interface AnalyticsSummary {
  totals?: Record<string, number>; detections_over_time?: Array<{ t?: string | number; label?: string; value?: number; count?: number }>;
  vehicle_distribution?: Record<string, number> | Array<{ label: string; value: number }>;
  alert_frequency?: Array<{ label?: string; t?: string | number; value?: number; count?: number }>;
  [k: string]: unknown;
}
export interface ApiKeyItem { id: string; name: string; prefix?: string; api_key?: string; created_at?: string; last_used_at?: string }
