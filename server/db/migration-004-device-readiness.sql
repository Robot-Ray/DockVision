-- Apply separately after migration-003; never on application startup.
BEGIN;

ALTER TABLE execution_devices ADD COLUMN readiness_code VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN'
  CHECK (readiness_code IN ('UNKNOWN', 'DOCKER_UNAVAILABLE', 'GUEST_NOT_READY',
    'GUEST_PREPARING', 'GUEST_PREPARATION_FAILED', 'AGENT_NOT_READY', 'GUEST_READY'));

COMMIT;