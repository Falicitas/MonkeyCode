BEGIN;
LOCK TABLE resource_import_uploads IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
    IF EXISTS (SELECT FROM resource_import_uploads WHERE chunk_size <> 67108864 AND cleaned_at IS NULL) THEN
        RAISE EXCEPTION '存在尚未清理的自适应分块上传，请先完成或取消上传并等待清理';
    END IF;
END $$;
ALTER TABLE resource_import_chunks DROP CONSTRAINT resource_import_chunks_size_check,
    ADD CHECK (size BETWEEN 1 AND 67108864);
ALTER TABLE resource_import_uploads DROP COLUMN chunk_size;
COMMIT;
