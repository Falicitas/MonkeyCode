-- name: CatalogMatches :many
WITH keys AS (
    SELECT item->>'kind' AS kind, item->>'raw_key' AS raw_key,
           coalesce(item->>'version','') AS version, coalesce(item->>'digest','') AS digest,
           (item->>'id')::uuid AS id,
           (item->>'expert')::uuid AS expert, item->>'name' AS name
    FROM jsonb_array_elements($1::jsonb) AS item
)
SELECT k.kind::text AS kind, k.raw_key::text AS raw_key, k.version::text AS version, k.digest::text AS digest, s.id AS id FROM keys k
JOIN skills s ON k.kind='skill' AND s.id=k.id
UNION ALL
SELECT k.kind, k.raw_key, k.version, k.digest, e.id FROM keys k
JOIN experts e ON k.kind='expert' AND e.id=k.id
UNION ALL
SELECT k.kind, k.raw_key, k.version, k.digest, r.id FROM keys k JOIN rules r ON k.kind='rule' AND r.id=k.id
UNION ALL
SELECT k.kind, k.raw_key, k.version, k.digest, b.id FROM keys k JOIN knowledge_bases b ON k.kind='knowledge_base' AND b.id=k.id
UNION ALL
SELECT k.kind, k.raw_key, k.version, k.digest, c.id FROM keys k JOIN connectors c ON k.kind='connector' AND c.id=k.id
UNION ALL
SELECT k.kind, k.raw_key, k.version, k.digest, s.id FROM keys k JOIN expert_skills x ON x.expert_id=k.expert
JOIN skills s ON s.id=x.skill_id AND s.name=k.name AND s.package_sha256=k.digest
WHERE k.version='' OR k.version=s.revision::text OR k.version=k.digest;

-- name: InsertUsage :exec
INSERT INTO session_turn_resource_usages(session_id,turn_index,resource_type,resource_id,reported_key,use_count,failed_count)
SELECT sqlc.arg(session_id)::uuid, u.turn_index, 'skill', u.resource_id, u.reported_key, u.use_count, u.failed_count
FROM jsonb_to_recordset(sqlc.arg(rows)::jsonb) AS u(turn_index integer, resource_id uuid, reported_key text, use_count integer, failed_count integer);
