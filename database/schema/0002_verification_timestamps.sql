DROP INDEX IF EXISTS verification_identifier_idx;

ALTER TABLE verification RENAME TO verification_legacy;

CREATE TABLE verification (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);

INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt)
SELECT id, identifier, value, expiresAt, createdAt, updatedAt FROM verification_legacy;

DROP TABLE verification_legacy;
CREATE INDEX verification_identifier_idx ON verification (identifier);
