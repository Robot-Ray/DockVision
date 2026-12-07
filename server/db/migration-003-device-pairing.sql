-- Apply separately to the existing cloud database; never on application startup.
BEGIN;

CREATE TABLE execution_pairings (
  pairing_hash CHAR(64) PRIMARY KEY,
  owner_user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  device_name VARCHAR(80) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX execution_pairings_owner_idx ON execution_pairings(owner_user_id);

CREATE TABLE execution_devices (
  device_id UUID PRIMARY KEY,
  owner_user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  device_name VARCHAR(80) NOT NULL,
  credential_hash CHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX execution_devices_owner_idx ON execution_devices(owner_user_id);

COMMIT;