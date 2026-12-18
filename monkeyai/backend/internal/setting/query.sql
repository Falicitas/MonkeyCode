-- name: GetSetting :one
SELECT
    KEY,
    value,
    schema_version,
    updated_by_user_id,
    updated_at
FROM
    settings
WHERE
    KEY = $1;

-- name: ListSettings :many
SELECT
    KEY,
    value,
    schema_version,
    updated_by_user_id,
    updated_at
FROM
    settings
WHERE key <> 'object_storage'
ORDER BY
    KEY;

-- name: LockLoginSettings :exec
-- 两项配置都可能还没有记录，不能仅依赖行锁。下一条语句读取排队期间已提交的配置。
SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':login-settings', 0));

-- name: CheckAdminLogin :one
WITH auth AS (SELECT coalesce((SELECT value FROM settings WHERE key='authentication'),'{}'::jsonb) AS value)
SELECT (a.value @> '{"email_code_enabled":true}')::boolean AS email_enabled,
    EXISTS (
        SELECT FROM users u
        LEFT JOIN user_identities directory ON directory.user_id = u.id
            AND directory.provider = 'ldap' AND directory.deleted_at IS NULL
        WHERE u.role = 'admin' AND u.status = 'active' AND u.deleted_at IS NULL
          AND CASE WHEN directory.user_id IS NOT NULL THEN
              EXISTS (SELECT FROM ldap_connections c WHERE c.enabled AND c.id::text = directory.issuer)
          ELSE
              (NOT (a.value @> '{"password_enabled":false}') AND nullif(u.password_hash,'') IS NOT NULL)
              OR (a.value @> '{"email_code_enabled":true}' AND btrim(u.email)<>'')
              OR EXISTS (
                  SELECT FROM user_identities i
                  JOIN jsonb_array_elements(nullif(a.value->'oauth_connections', 'null'::jsonb)) AS o ON o->>'provider' = i.provider
                      AND coalesce(nullif(o->>'issuer_url', ''), o->>'provider') = i.issuer
                  WHERE i.user_id = u.id AND i.deleted_at IS NULL AND o @> '{"enabled":true}'
              )
          END
    ) AS available
FROM auth a;

-- name: DeleteEmail :exec
WITH removed AS (
    DELETE FROM settings WHERE key = 'email'
)
UPDATE settings
SET value = value || '{"email_code_enabled":false,"email_code_auto_registration_enabled":false}'::jsonb,
    updated_by_user_id = sqlc.arg(actor)::uuid,
    updated_at = now()
WHERE key = 'authentication'
    AND NOT (value @> '{"email_code_enabled":false,"email_code_auto_registration_enabled":false}'::jsonb);

-- name: ProxyInUse :one
SELECT EXISTS (
    SELECT 1 FROM models m WHERE m.proxy_id = $1 AND m.deleted_at IS NULL
    UNION ALL
    SELECT 1 FROM connectors c WHERE c.proxy_id = $1 AND c.deleted_at IS NULL
);

-- name: PutSetting :one
INSERT INTO settings (KEY, value, schema_version, updated_by_user_id)
    VALUES ($1, $2, $3, $4)
ON CONFLICT (KEY)
    DO UPDATE SET
        -- These fields are owned by their PATCH endpoints, not by a stale authentication form.
        value = CASE WHEN settings.key = 'authentication'
            THEN EXCLUDED.value || COALESCE((SELECT jsonb_object_agg(f.key,f.value)
                FROM jsonb_each(settings.value) AS f WHERE f.key IN ('email_code_auto_registration_domains','client_access_policy')), '{}'::jsonb)
            ELSE EXCLUDED.value END,
        schema_version = EXCLUDED.schema_version,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_at = now()
    RETURNING KEY,
    value,
    schema_version,
    updated_by_user_id,
    updated_at;

-- name: PatchMemberPolicy :one
INSERT INTO settings (key,value,schema_version,updated_by_user_id)
VALUES ('member_resource_policy', jsonb_set(sqlc.arg(defaults)::jsonb,
 ARRAY[sqlc.arg(kind)::text,sqlc.arg(operation)::text], to_jsonb(sqlc.arg(mode)::text)), 1, sqlc.arg(actor)::uuid)
ON CONFLICT (key) DO UPDATE SET
 value=jsonb_set(settings.value, ARRAY[sqlc.arg(kind)::text,sqlc.arg(operation)::text], to_jsonb(sqlc.arg(mode)::text)),
 updated_by_user_id=EXCLUDED.updated_by_user_id, updated_at=now()
RETURNING key,value,schema_version,updated_by_user_id,updated_at;

-- name: PatchRegistrationDomains :execrows
UPDATE settings SET value=jsonb_set(value,'{email_code_auto_registration_domains}',sqlc.arg(domains)::jsonb), updated_by_user_id=sqlc.arg(actor)::uuid, updated_at=now()
WHERE key='authentication' AND value @> '{"email_code_auto_registration_enabled":true}'::jsonb;

-- name: PatchClientAccess :one
INSERT INTO settings (key,value,schema_version,updated_by_user_id)
VALUES ('authentication',jsonb_build_object('client_access_policy', jsonb_build_object(sqlc.arg(client_id)::text, sqlc.arg(enabled)::boolean)),1,sqlc.arg(actor)::uuid)
ON CONFLICT (key) DO UPDATE SET value=jsonb_set(settings.value,'{client_access_policy}',
    COALESCE(settings.value->'client_access_policy','{}'::jsonb) || (EXCLUDED.value->'client_access_policy')),
    updated_by_user_id=EXCLUDED.updated_by_user_id, updated_at=now()
RETURNING value;
