BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
DECLARE
    rel regclass;
    child regclass;
    check_name text;
BEGIN
    IF to_regclass('asr_calls') IS NULL THEN
        RAISE EXCEPTION '请先完成版本 78 的语音计费迁移';
    END IF;

    -- 修订版 78 或手动清理后不再对计费表执行 ALTER TABLE，避免重复申请排他锁。
    FOR rel, check_name IN
        SELECT unnest(ARRAY[source_relation, target_relation]), 'billing_transactions_category_check'
        FROM billing_activity_partition_state WHERE table_name = 'billing_transactions'
        UNION ALL
        SELECT unnest(ARRAY[source_relation, target_relation]), 'credit_ledger_entries_category_check'
        FROM billing_ledger_partition_state
    LOOP
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = rel AND contype = 'c' AND conname = check_name) THEN
            EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', rel, check_name);
        END IF;

        -- 父表删除后，周分区可能仍有 LIKE INCLUDING CONSTRAINTS 复制的本地约束。
        FOR child IN
            SELECT p.relid FROM pg_partition_tree(rel) p
            JOIN pg_constraint c ON c.conrelid = p.relid
            WHERE p.level > 0 AND c.contype = 'c' AND c.conname = check_name
            ORDER BY p.level, p.relid
        LOOP
            EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', child, check_name);
        END LOOP;
    END LOOP;
END $$;

COMMIT;
