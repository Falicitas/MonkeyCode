BEGIN;
SET LOCAL lock_timeout = '2s';
SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':session-turns-monthly',0));
LOCK TABLE sessions,session_resource_snapshot_items IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE p session_turns_partition_state; rel regclass; used boolean; predicate text; drops text;
BEGIN
    SELECT * INTO STRICT p FROM session_turns_partition_state FOR UPDATE;
    IF to_regclass('session_turn_resource_usages') IS NOT NULL THEN
        LOCK TABLE session_turn_resource_usages IN ACCESS EXCLUSIVE MODE;
        IF EXISTS (SELECT FROM session_turn_resource_usages) THEN
            RAISE EXCEPTION '已有新版上报数据，不得直接降级结构';
        END IF;
    END IF;
    DROP INDEX IF EXISTS sessions_reporting_cohort,session_turns_expert_coverage,session_turns_expert_window;
    FOREACH rel IN ARRAY ARRAY['sessions'::regclass, 'session_resource_snapshot_items'::regclass, p.source_relation, p.target_relation] LOOP
        -- 观察期可能在升级后才结束。只检查和删除本次迁移实际存在的列。
        SELECT string_agg(format('%I IS NOT NULL', attname), ' OR '),
               string_agg(format('DROP COLUMN %I', attname), ', ')
        INTO predicate, drops FROM pg_attribute
        WHERE attrelid=rel AND NOT attisdropped AND attname = ANY (
            CASE WHEN rel='sessions'::regclass THEN ARRAY['state_hash_version']
                 WHEN rel='session_resource_snapshot_items'::regclass THEN ARRAY['catalog_resource_id']
                 ELSE ARRAY['expert_id','report_hash_version','snapshot_covered_types','usage_covered_types'] END
        );
        CONTINUE WHEN drops IS NULL;
        EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE', rel);
        EXECUTE format('SELECT EXISTS (SELECT FROM %s WHERE %s)', rel, predicate) INTO used;
        IF used THEN RAISE EXCEPTION '% 已有新版上报数据，不能降级', rel; END IF;
        IF rel = p.source_relation THEN DROP VIEW IF EXISTS session_turns_original; END IF;
        EXECUTE format('ALTER TABLE %s %s', rel, drops);
        IF rel = p.source_relation THEN
            EXECUTE format('CREATE VIEW session_turns_original AS SELECT * FROM %s',rel);
        END IF;
    END LOOP;
END $$;
DROP TABLE IF EXISTS session_turn_resource_usages;
COMMIT;
