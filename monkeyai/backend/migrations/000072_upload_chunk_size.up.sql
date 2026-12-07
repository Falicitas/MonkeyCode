BEGIN;
ALTER TABLE resource_import_uploads ADD COLUMN chunk_size bigint NOT NULL DEFAULT 67108864
    CHECK (chunk_size IN (4194304, 16777216, 67108864, 134217728, 268435456));
ALTER TABLE resource_import_chunks DROP CONSTRAINT resource_import_chunks_size_check,
    ADD CHECK (size BETWEEN 1 AND 268435456);
COMMIT;
