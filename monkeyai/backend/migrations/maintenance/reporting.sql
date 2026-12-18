-- 使用单独的 psql 会话，保持自动提交；分区维护和 75 号升降级共用这把锁。
\set ON_ERROR_STOP on
SET lock_timeout = '2s';
SELECT pg_advisory_lock(hashtextextended(current_schema() || ':session-turns-monthly',0));

CREATE INDEX CONCURRENTLY IF NOT EXISTS sessions_reporting_cohort ON sessions (id) INCLUDE (owner_user_id,parent_session_id)
    WHERE NOT placeholder AND reporting_enabled_at IS NOT NULL AND deleted_at IS NULL AND purged_at IS NULL;

-- 分区父表不支持并发建索引，先建空父索引，再逐个并发创建并挂接叶子索引。
SELECT target_relation AS parent FROM session_turns_partition_state
\gset
CREATE INDEX IF NOT EXISTS session_turns_expert_window ON ONLY :parent (started_at) INCLUDE (session_id,expert_id);
CREATE INDEX IF NOT EXISTS session_turns_expert_coverage ON ONLY :parent (started_at,session_id)
    WHERE 'expert'=ANY(snapshot_covered_types);

WITH definitions(parent_idx, suffix, spec) AS (VALUES
    ('session_turns_expert_window'::regclass, 'window', '(started_at) INCLUDE (session_id,expert_id)'),
    ('session_turns_expert_coverage'::regclass, 'coverage', '(started_at,session_id) WHERE ''expert''=ANY(snapshot_covered_types)')
), pending AS (
    SELECT p.relid, d.*, format('reporting_%s_%s',p.relid::oid,d.suffix) AS child_idx
    FROM pg_partition_tree(:'parent'::regclass) p CROSS JOIN definitions d
    WHERE p.isleaf AND NOT EXISTS (
        SELECT FROM pg_inherits i JOIN pg_index x ON x.indexrelid=i.inhrelid
        WHERE i.inhparent=d.parent_idx AND x.indrelid=p.relid)
)
SELECT format('CREATE INDEX CONCURRENTLY IF NOT EXISTS %I ON %s %s',child_idx,relid,spec),
       format('ALTER INDEX %s ATTACH PARTITION %I',parent_idx,child_idx)
FROM pending ORDER BY relid,suffix
\gexec

DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_index WHERE NOT indisvalid AND indexrelid IN
        ('sessions_reporting_cohort'::regclass,'session_turns_expert_window'::regclass,'session_turns_expert_coverage'::regclass)) THEN
        RAISE EXCEPTION '上报索引无效，请核实并发建索引结果';
    END IF;
END $$;

SELECT format('ALTER TABLE %s %s',c.conrelid::regclass,
    string_agg(format('VALIDATE CONSTRAINT %I',c.conname),', '))
FROM pg_constraint c CROSS JOIN session_turns_partition_state p
WHERE c.conrelid IN (p.source_relation,p.target_relation) AND NOT c.convalidated
    AND c.conname IN ('reporting_snapshot_types','reporting_usage_types')
GROUP BY c.conrelid
\gexec
SELECT pg_advisory_unlock(hashtextextended(current_schema() || ':session-turns-monthly',0));
