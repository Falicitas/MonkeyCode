CREATE OR REPLACE VIEW effective_resource_grants AS
SELECT resource_type, resource_id, user_id, group_id, all_users, access_level, usage_requirement
FROM resource_access_grants;
