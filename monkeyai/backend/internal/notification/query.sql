-- name: Publish :one
INSERT INTO notifications (kind, actor_id, idempotency_key, request_hash, title, content)
VALUES ('announcement', sqlc.arg(actor_id), sqlc.arg(request_id)::text,
        sqlc.arg(digest)::text, sqlc.arg(title), sqlc.arg(body))
ON CONFLICT (actor_id, idempotency_key) WHERE kind = 'announcement' DO NOTHING
RETURNING id, created_at;

-- name: Publication :one
SELECT n.id, n.created_at, n.request_hash::text AS digest,
       (SELECT count(*) FROM notification_recipients r WHERE r.notification_id = n.id) AS recipient_count
FROM notifications n
WHERE n.kind = 'announcement' AND n.actor_id = $1 AND n.idempotency_key = sqlc.arg(request_id)::text;

-- name: Deliver :execrows
-- Validate the explicit selections and expand membership in one snapshot.
-- Both input arrays are already deduplicated and the virtual root is passed separately.
WITH RECURSIVE chosen AS (
    SELECT id FROM groups WHERE id = ANY(sqlc.arg(group_ids)::uuid[]) AND deleted_at IS NULL
), descendants AS (
    SELECT id FROM chosen
    UNION
    SELECT g.id FROM groups g JOIN descendants d ON g.parent_id = d.id
    WHERE g.deleted_at IS NULL
), explicit_users AS (
    SELECT id FROM users WHERE id = ANY(sqlc.arg(user_ids)::uuid[])
        AND status = 'active' AND deleted_at IS NULL
)
INSERT INTO notification_recipients (notification_id, user_id)
SELECT sqlc.arg(notification_id)::uuid, u.id
FROM users u
WHERE u.status = 'active' AND u.deleted_at IS NULL
  AND (SELECT count(*) FROM chosen) = cardinality(sqlc.arg(group_ids)::uuid[])
  AND (SELECT count(*) FROM explicit_users) = cardinality(sqlc.arg(user_ids)::uuid[])
  AND (sqlc.arg(everyone)::boolean OR u.id IN (SELECT id FROM explicit_users)
       OR u.id IN (SELECT gu.user_id FROM group_users gu JOIN descendants d ON gu.group_id = d.id
                   WHERE gu.removed_at IS NULL))
ORDER BY u.id;

-- name: Notify :exec
WITH message AS (
    INSERT INTO notifications (kind, source_id, actor_id, title, content)
    VALUES (sqlc.arg(kind), sqlc.arg(source_id)::uuid, sqlc.arg(actor_id), sqlc.arg(title), sqlc.arg(body))
    RETURNING id
)
INSERT INTO notification_recipients (notification_id, user_id)
SELECT id, sqlc.arg(user_id)::uuid FROM message;

-- name: Edit :execrows
UPDATE notifications
SET title = coalesce(sqlc.narg(title)::text, title),
    content = coalesce(sqlc.narg(body)::text, content)
WHERE id = sqlc.arg(id) AND deleted_at IS NULL;

-- name: Delete :execrows
UPDATE notifications SET deleted_at = coalesce(deleted_at, now()) WHERE id = $1;

-- name: ListAdmin :many
SELECT n.id, n.kind, n.source_id, n.title, n.actor_id, u.name AS actor_name, n.created_at,
       (SELECT count(*) FROM notification_recipients r WHERE r.notification_id = n.id) AS recipient_count,
       (SELECT count(*) FROM notification_recipients r WHERE r.notification_id = n.id AND r.read_at IS NOT NULL) AS read_count
FROM notifications n JOIN users u ON n.actor_id = u.id
WHERE n.deleted_at IS NULL AND (sqlc.arg(kind)::text = '' OR n.kind = sqlc.arg(kind))
  AND strpos(lower(n.title), lower(sqlc.arg(keyword)::text)) > 0
  AND (sqlc.arg(recipient_id)::text = '' OR EXISTS (
      SELECT 1 FROM notification_recipients r
      WHERE r.notification_id = n.id AND r.user_id = NULLIF(sqlc.arg(recipient_id)::text, '')::uuid
  ))
ORDER BY n.created_at DESC, n.id DESC
LIMIT sqlc.arg(page_limit)::int OFFSET sqlc.arg(page_offset)::int;

-- name: CountAdmin :one
SELECT count(*) FROM notifications n
WHERE n.deleted_at IS NULL AND (sqlc.arg(kind)::text = '' OR n.kind = sqlc.arg(kind))
  AND strpos(lower(n.title), lower(sqlc.arg(keyword)::text)) > 0
  AND (sqlc.arg(recipient_id)::text = '' OR EXISTS (
      SELECT 1 FROM notification_recipients r
      WHERE r.notification_id = n.id AND r.user_id = NULLIF(sqlc.arg(recipient_id)::text, '')::uuid
  ));

-- name: AdminDetail :one
SELECT n.id, n.kind, n.source_id, n.title, n.content AS body, n.actor_id, u.name AS actor_name, n.created_at,
       (SELECT count(*) FROM notification_recipients r WHERE r.notification_id = n.id) AS recipient_count,
       (SELECT count(*) FROM notification_recipients r WHERE r.notification_id = n.id AND r.read_at IS NOT NULL) AS read_count
FROM notifications n JOIN users u ON n.actor_id = u.id
WHERE n.id = $1 AND n.deleted_at IS NULL;

-- name: CountRecipients :one
SELECT count(r.id)
FROM notifications n LEFT JOIN notification_recipients r ON r.notification_id = n.id
WHERE n.id = $1 AND n.deleted_at IS NULL
GROUP BY n.id;

-- name: Recipients :many
SELECT r.user_id, u.name AS user_name, u.email AS user_email, r.read_at
FROM notification_recipients r JOIN users u ON r.user_id = u.id
WHERE r.notification_id = $1
ORDER BY r.read_at DESC NULLS LAST, r.id ASC
LIMIT sqlc.arg(page_limit)::int OFFSET sqlc.arg(page_offset)::int;

-- name: ListMine :many
SELECT n.id, n.kind, n.source_id, n.title, n.created_at, r.read_at
FROM notification_recipients r JOIN notifications n ON n.id = r.notification_id
WHERE r.user_id = $1 AND n.deleted_at IS NULL AND (sqlc.arg(kind)::text = '' OR n.kind = sqlc.arg(kind))
ORDER BY n.created_at DESC, n.id DESC
LIMIT sqlc.arg(page_limit)::int OFFSET sqlc.arg(page_offset)::int;

-- name: CountMine :one
SELECT count(*)
FROM notification_recipients r JOIN notifications n ON n.id = r.notification_id
WHERE r.user_id = $1 AND n.deleted_at IS NULL AND (sqlc.arg(kind)::text = '' OR n.kind = sqlc.arg(kind));

-- name: MyDetail :one
SELECT n.id, n.kind, n.source_id, n.title, n.created_at, r.read_at, n.content AS body
FROM notification_recipients r JOIN notifications n ON n.id = r.notification_id
WHERE n.id = $1 AND r.user_id = $2 AND n.deleted_at IS NULL
FOR SHARE OF n FOR UPDATE OF r;

-- name: MarkRead :one
UPDATE notification_recipients SET read_at = clock_timestamp()
WHERE notification_id = $1 AND user_id = $2 AND read_at IS NULL
RETURNING read_at;

-- name: ReadAll :execrows
UPDATE notification_recipients r SET read_at = statement_timestamp()
FROM notifications n
WHERE r.notification_id = n.id AND r.user_id = $1 AND r.read_at IS NULL AND n.deleted_at IS NULL;

-- name: ImageCandidates :many
SELECT n.content FROM notifications n JOIN notification_recipients r ON r.notification_id=n.id
WHERE r.user_id=sqlc.arg(user_id) AND n.deleted_at IS NULL
  AND strpos(n.content, sqlc.arg(image_name)::text)>0;

-- name: CountUnreadMine :one
SELECT count(*)
FROM notification_recipients r JOIN notifications n ON n.id = r.notification_id
WHERE r.user_id = $1 AND r.read_at IS NULL AND n.deleted_at IS NULL;
