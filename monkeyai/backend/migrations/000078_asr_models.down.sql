BEGIN;

DO $$
DECLARE
    rel regclass;
    child regclass;
    check_name text;
    categories text;
BEGIN
    IF to_regclass('asr_calls') IS NULL THEN
        RETURN;
    END IF;

    LOCK TABLE models, asr_calls IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM asr_calls)
       OR EXISTS (SELECT 1 FROM models WHERE kind = 'asr' OR asr_config IS NOT NULL OR asr_pricing IS NOT NULL) THEN
        RAISE EXCEPTION '已有语音模型配置或调用记录，不能回退至版本 77';
    END IF;

    ALTER TABLE models
        ADD CONSTRAINT models_protocol_check CHECK (protocol IN (
            'openai_chat_completions', 'openai_responses', 'anthropic', 'image_generation', 'video_generation', 'openai_embeddings')),
        ADD CONSTRAINT models_kind_check CHECK (kind IN ('text', 'image', 'video', 'embedding')),
        ADD CONSTRAINT models_kind_config_check CHECK (
            (kind = 'text' AND provider = 'passthrough'
                AND protocol IN ('openai_chat_completions', 'openai_responses', 'anthropic')
                AND image_config IS NULL AND image_pricing IS NULL
                AND video_config IS NULL AND video_pricing IS NULL
                AND embedding_config IS NULL)
            OR (kind = 'image' AND provider <> 'passthrough' AND protocol = 'image_generation'
                AND image_config IS NOT NULL AND image_pricing IS NOT NULL
                AND video_config IS NULL AND video_pricing IS NULL
                AND embedding_config IS NULL
                AND advanced_config = '{}'::jsonb AND credit_multiplier = 1)
            OR (kind = 'video' AND provider IN ('xai', 'minimax', 'volcengine', 'agnes') AND protocol = 'video_generation'
                AND image_config IS NULL AND image_pricing IS NULL
                AND video_config IS NOT NULL AND video_pricing IS NOT NULL
                AND embedding_config IS NULL
                AND advanced_config = '{}'::jsonb AND credit_multiplier = 1)
            OR (kind = 'embedding' AND provider = 'passthrough' AND protocol = 'openai_embeddings'
                AND embedding_config IS NOT NULL
                AND image_config IS NULL AND image_pricing IS NULL
                AND video_config IS NULL AND video_pricing IS NULL
                AND advanced_config = '{}'::jsonb)
        );

    ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_key_check,
        ADD CONSTRAINT settings_key_check CHECK (key IN ('branding','authentication','email','billing','session_reporting','proxies','mcp','model_network','member_resource_policy','kb_concurrency','object_storage'));

    FOR rel, check_name, categories IN
        SELECT unnest(ARRAY[source_relation, target_relation]), 'billing_transactions_category_check',
               $list$'model', 'tool', 'image', 'video', 'environment'$list$
        FROM billing_activity_partition_state WHERE table_name = 'billing_transactions'
        UNION ALL
        SELECT unnest(ARRAY[source_relation, target_relation]), 'credit_ledger_entries_category_check',
               $list$'model', 'tool', 'image', 'video', 'environment', 'other'$list$
        FROM billing_ledger_partition_state
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', rel, check_name);
        -- 通过 LIKE INCLUDING CONSTRAINTS 创建的周分区还可能保留同名本地约束。
        FOR child IN SELECT relid FROM pg_partition_tree(rel) WHERE level > 0 ORDER BY level LOOP
            EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', child, check_name);
        END LOOP;
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (category IN (%s))', rel, check_name, categories);
    END LOOP;

    DROP TABLE asr_calls;
    ALTER TABLE models DROP COLUMN asr_config, DROP COLUMN asr_pricing;
END $$;

COMMIT;
