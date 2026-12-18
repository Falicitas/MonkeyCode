-- name: ReadState :one
SELECT s.mode, coalesce(o.value->'destination','{"kind":"instance"}'::jsonb)::jsonb AS destination,
 s.revision,coalesce(s.active::text,'')::text AS active_id,coalesce(s.previous::text,'')::text AS previous_id,
 coalesce(r.version,'')::text AS version,decode(o.value->>'secret','base64')::bytea AS secret,
 coalesce(r.root_url,'')::text AS active_root, coalesce(r.storage_kind,'')::text AS active_kind
FROM client_distribution s LEFT JOIN client_releases r ON r.id=s.active
LEFT JOIN settings o ON o.key='object_storage' WHERE singleton;
-- name: SaveMode :execrows
UPDATE client_distribution SET mode=$1,revision=revision+1 WHERE singleton AND revision=$2;
-- name: SaveStorage :execrows
WITH changed AS (
 UPDATE client_distribution AS d SET revision=d.revision+1 WHERE d.singleton AND d.revision=sqlc.arg(revision) RETURNING d.singleton
)
INSERT INTO settings (key,value,updated_by_user_id)
SELECT 'object_storage',sqlc.arg(config)::jsonb,sqlc.arg(actor)::uuid FROM changed
ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_by_user_id=excluded.updated_by_user_id,updated_at=now();
-- name: ReadDistribution :one
SELECT d.mode, d.revision, coalesce(d.active::text,'')::text AS active_id,
 coalesce(d.previous::text,'')::text AS previous_id, coalesce(a.version,'')::text AS version,
 coalesce(o.value->'destination','{"kind":"instance"}'::jsonb)::jsonb AS destination,
 coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',r.id,'version',r.version,'created_at',r.created_at,'targets',r.targets,
   'storage_kind',r.storage_kind,'root_url',CASE WHEN r.storage_kind IS NULL THEN r.root_url END
 ) ORDER BY r.created_at DESC, r.id DESC) FROM client_releases r WHERE r.deleted_at IS NULL), '[]'::jsonb)::jsonb AS releases
FROM client_distribution d LEFT JOIN client_releases a ON a.id=d.active
LEFT JOIN settings o ON o.key='object_storage' WHERE d.singleton;

-- name: SelectRelease :execrows
UPDATE client_distribution AS d SET
 previous=CASE WHEN d.active=r.id THEN d.previous ELSE d.active END, active=r.id,
 mode=CASE WHEN sqlc.arg(switch_source)::boolean THEN 'offline' ELSE d.mode END,
 revision=d.revision+1
FROM client_releases r
WHERE d.singleton AND d.revision=sqlc.arg(revision) AND r.deleted_at IS NULL
 AND r.id=coalesce(nullif(sqlc.arg(target)::text,'')::uuid,d.previous)
 AND (sqlc.arg(switch_source)::boolean OR d.active IS DISTINCT FROM r.id);

-- name: DeleteRelease :execrows
WITH changed AS (
 UPDATE client_distribution AS d SET previous=nullif(d.previous,sqlc.arg(target)::uuid),revision=d.revision+1
 WHERE d.singleton AND d.revision=sqlc.arg(revision) AND d.active IS DISTINCT FROM sqlc.arg(target)::uuid
 AND EXISTS (SELECT 1 FROM client_releases r WHERE r.id=sqlc.arg(target)::uuid AND r.deleted_at IS NULL)
 RETURNING d.singleton
)
UPDATE client_releases SET deleted_at=now() WHERE id=sqlc.arg(target)::uuid AND EXISTS(SELECT 1 FROM changed);
-- name: ReleaseConflict :one
SELECT EXISTS(SELECT 1 FROM client_releases WHERE publisher=$1 AND release_id=$2 AND digest<>$3);
-- name: InsertRelease :exec
INSERT INTO client_releases(id,publisher,release_id,digest,version,root_url,downloads,targets,actor,storage_kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8,sqlc.arg(actor_id)::uuid,sqlc.arg(storage_kind)::text);
-- name: PublishRelease :one
-- 跨存储的包只进入历史，切换源时由 SelectRelease 一次更新模式和生效版本。
WITH choice AS (
    SELECT n.id, d.active IS NULL OR n.storage_kind = sqlc.arg(active_kind)::text AS activate
    FROM client_distribution d
    JOIN client_releases n ON n.id=sqlc.arg(release)::uuid AND n.deleted_at IS NULL
    WHERE d.singleton
)
UPDATE client_distribution d SET
    previous=CASE WHEN c.activate THEN d.active ELSE d.previous END,
    active=CASE WHEN c.activate THEN c.id ELSE d.active END,
    revision=d.revision+1
FROM choice c WHERE d.singleton AND d.revision=sqlc.arg(revision)
RETURNING d.active::text AS active_id;
-- name: Source :one
SELECT mode,coalesce(r.root_url,'')::text AS root FROM client_distribution s LEFT JOIN client_releases r ON r.id=s.active WHERE singleton;
-- name: Downloads :one
SELECT (CASE WHEN s.mode='online' THEN sqlc.arg(official)::jsonb ELSE coalesce((
    SELECT jsonb_object_agg(key, CASE
        WHEN (starts_with(value, r.root_url || 'desktop/') OR starts_with(value, r.root_url || 'mobile/'))
             AND strpos(value, '?') = 0
        THEN sqlc.arg(prefix)::text || substr(value, length(r.root_url) + 1)
        ELSE value END)
    FROM jsonb_each_text(r.downloads)
), '{}'::jsonb) END)::jsonb
FROM client_distribution s LEFT JOIN client_releases r ON r.id=s.active WHERE s.singleton;
