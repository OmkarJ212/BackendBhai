-- Performance indexes for topology aggregation and request summary pagination
CREATE INDEX IF NOT EXISTS idx_spans_type_service ON spans(span_type, service_name);
CREATE INDEX IF NOT EXISTS idx_spans_type_start_time ON spans(span_type, start_time DESC);
CREATE INDEX IF NOT EXISTS idx_log_events_trace_level ON log_events(trace_id, level);

