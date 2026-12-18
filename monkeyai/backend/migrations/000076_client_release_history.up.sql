BEGIN;
-- 升级前的发布未记录存储类型，读取时按下载根地址识别。
ALTER TABLE client_releases
    ADD COLUMN IF NOT EXISTS storage_kind text CHECK (storage_kind IN ('instance', 'oss')),
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
COMMIT;
