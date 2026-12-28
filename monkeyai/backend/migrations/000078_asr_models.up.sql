BEGIN;

ALTER TABLE models
    ADD COLUMN IF NOT EXISTS asr_config jsonb,
    ADD COLUMN IF NOT EXISTS asr_pricing jsonb,
    DROP CONSTRAINT IF EXISTS models_protocol_check,
    DROP CONSTRAINT IF EXISTS models_kind_check,
    DROP CONSTRAINT IF EXISTS models_kind_config_check;

DO $$
DECLARE
    rel regclass;
    child regclass;
    check_name text;
    categories text;
BEGIN
    -- 调用表在同一事务内最后创建，重放时无需再次校验历史交易和流水。
    IF to_regclass('asr_calls') IS NOT NULL THEN
        RETURN;
    END IF;

    ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_key_check,
        ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy','kb_concurrency','object_storage','asr'));

    FOR rel, check_name, categories IN
        SELECT unnest(ARRAY[source_relation, target_relation]), 'billing_transactions_category_check',
               $list$'model', 'tool', 'image', 'video', 'environment', 'asr'$list$
        FROM billing_activity_partition_state WHERE table_name = 'billing_transactions'
        UNION ALL
        SELECT unnest(ARRAY[source_relation, target_relation]), 'credit_ledger_entries_category_check',
               $list$'model', 'tool', 'image', 'video', 'environment', 'asr', 'other'$list$
        FROM billing_ledger_partition_state
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', rel, check_name);
        -- 通过 LIKE INCLUDING CONSTRAINTS 创建的周分区还可能保留同名本地约束。
        FOR child IN SELECT relid FROM pg_partition_tree(rel) WHERE level > 0 ORDER BY level LOOP
            EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', child, check_name);
        END LOOP;
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (category IN (%s))', rel, check_name, categories);
    END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS asr_calls (
    id uuid PRIMARY KEY REFERENCES billing_transactions_keys(id),
    asr_session_id uuid NOT NULL UNIQUE,
    user_id uuid NOT NULL REFERENCES users(id),
    model_id uuid NOT NULL REFERENCES models(id),
    effective_max_seconds integer NOT NULL CHECK (effective_max_seconds > 0),
    input_pcm_bytes bigint NOT NULL DEFAULT 0 CHECK (input_pcm_bytes BETWEEN 0 AND effective_max_seconds::bigint * 32000 AND input_pcm_bytes % 2 = 0),
    audio_ms bigint NOT NULL DEFAULT 0 CHECK (audio_ms BETWEEN 0 AND input_pcm_bytes / 32),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'delivering', 'written', 'failed', 'cancelled')),
    error_code text NOT NULL DEFAULT '',
    reason text NOT NULL DEFAULT '',
    provider_task_id text NOT NULL DEFAULT '',
    provider_audio_ms bigint,
    started_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '6 minutes')
);
CREATE UNIQUE INDEX IF NOT EXISTS asr_calls_active ON asr_calls(user_id) WHERE status IN ('active', 'delivering');
CREATE INDEX IF NOT EXISTS asr_calls_expiry ON asr_calls(expires_at) WHERE status IN ('active', 'delivering');
CREATE INDEX IF NOT EXISTS asr_calls_user_time ON asr_calls(user_id, started_at DESC);

COMMIT;
