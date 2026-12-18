BEGIN;
SET LOCAL lock_timeout = '2s';
SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':session-turns-monthly',0));

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS state_hash_version smallint;
ALTER TABLE session_resource_snapshot_items ADD COLUMN IF NOT EXISTS catalog_resource_id uuid;

DO $$
DECLARE
    p session_turns_partition_state;
    rel regclass;
    -- 老客户端的 jsonb_populate_record 会显式插入 NULL，不能强制新列非空。
    ddl CONSTANT text := $sqlc$
        ALTER TABLE session_turns
            ADD COLUMN IF NOT EXISTS expert_id uuid,
            ADD COLUMN IF NOT EXISTS report_hash_version smallint,
            ADD COLUMN IF NOT EXISTS snapshot_covered_types text[],
            ADD COLUMN IF NOT EXISTS usage_covered_types text[]
    $sqlc$;
BEGIN
    SELECT * INTO STRICT p FROM session_turns_partition_state FOR UPDATE;
    FOREACH rel IN ARRAY ARRAY[p.source_relation, p.target_relation] LOOP
        CONTINUE WHEN rel = p.source_relation AND p.phase = 'partitioned' AND NOT p.mirror_legacy;
        EXECUTE replace(ddl, 'session_turns', rel::text);
        -- 新写入立即校验；历史验证留到独立维护窗口，避免在排他锁内扫表。
        IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid=rel AND conname='reporting_snapshot_types') THEN
            EXECUTE format('ALTER TABLE %s ADD CONSTRAINT reporting_snapshot_types CHECK
                (snapshot_covered_types <@ ARRAY[''knowledge_base'',''skill'',''expert'',''connector'',''rule'']::text[]) NOT VALID',rel);
        END IF;
        IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid=rel AND conname='reporting_usage_types') THEN
            EXECUTE format('ALTER TABLE %s ADD CONSTRAINT reporting_usage_types CHECK
                (usage_covered_types <@ ARRAY[''rule'',''knowledge_base'']::text[]) NOT VALID',rel);
        END IF;
        IF rel = p.source_relation THEN
            EXECUTE format('CREATE OR REPLACE VIEW session_turns_original AS SELECT * FROM %s', rel);
        END IF;
    END LOOP;
    -- 空库直接建索引。存量库只读文件大小，不在升级事务内扫描历史数据。
    IF NOT EXISTS (SELECT FROM pg_partition_tree(p.target_relation) WHERE isleaf AND pg_relation_size(relid)>0) THEN
        EXECUTE format('CREATE INDEX IF NOT EXISTS session_turns_expert_window ON %s (started_at) INCLUDE (session_id,expert_id)', p.target_relation);
        EXECUTE format('CREATE INDEX IF NOT EXISTS session_turns_expert_coverage ON %s (started_at,session_id)
            WHERE ''expert''=ANY(snapshot_covered_types)', p.target_relation);
    END IF;
    IF pg_relation_size('sessions')=0 THEN
        CREATE INDEX IF NOT EXISTS sessions_reporting_cohort ON sessions (id) INCLUDE (owner_user_id,parent_session_id)
            WHERE NOT placeholder AND reporting_enabled_at IS NOT NULL AND deleted_at IS NULL AND purged_at IS NULL;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS session_turn_resource_usages (
    session_id    uuid NOT NULL,
    turn_index    integer NOT NULL,
    resource_type text NOT NULL CHECK (resource_type IN ('knowledge_base', 'skill', 'rule')),
    resource_id   uuid,
    reported_key  text CHECK (btrim(reported_key) <> ''),
    use_count     integer NOT NULL CHECK (use_count > 0),
    failed_count  integer CHECK (failed_count BETWEEN 0 AND use_count),
    UNIQUE NULLS NOT DISTINCT (session_id, turn_index, resource_type, resource_id, reported_key),
    CHECK (resource_id IS NOT NULL OR resource_type = 'skill'),
    CHECK (resource_id IS NULL OR reported_key IS NULL),
    CHECK (resource_type <> 'skill' OR resource_id IS NOT NULL OR failed_count IS NOT NULL),
    FOREIGN KEY (session_id, turn_index) REFERENCES session_turns_keys(session_id, turn_index) ON DELETE CASCADE,
    CHECK (resource_type <> 'rule' OR (use_count = 1 AND failed_count IS NULL))
);

COMMIT;
