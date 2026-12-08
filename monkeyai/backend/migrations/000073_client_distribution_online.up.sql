BEGIN;
ALTER TABLE client_distribution ALTER COLUMN mode SET DEFAULT 'online';
UPDATE client_distribution SET mode = 'online', revision = revision + 1
WHERE mode = 'offline' AND active IS NULL;
ALTER TABLE client_distribution ADD CONSTRAINT client_distribution_offline_requires_release
    CHECK (mode <> 'offline' OR active IS NOT NULL);
COMMIT;
