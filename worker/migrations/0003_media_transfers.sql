-- Resumable file transfers for existing private ingestion jobs.
CREATE TABLE IF NOT EXISTS media_transfers (
  job_id TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('r2', 'gemini')),
  state_json TEXT NOT NULL,
  PRIMARY KEY (job_id, stage)
);
