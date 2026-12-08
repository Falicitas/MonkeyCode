BEGIN;
ALTER TABLE client_distribution DROP CONSTRAINT client_distribution_offline_requires_release,
    ALTER COLUMN mode SET DEFAULT 'offline';
COMMIT;
