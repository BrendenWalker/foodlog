-- Claim the legacy "default" partition as another user id (run once).
-- Example: rename default → brenden after setting FOODLOG_SYNC_SECRETS=brenden:<token>
--
--   psql "$DATABASE_URL" -v new_user=brenden -f server/scripts/rename-user.sql
--
-- Or replace :'new_user' / the literal below manually.

\set new_user 'brenden'

UPDATE meta SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE mutations SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE foods SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE "foodComponents" SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE entries SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE targets SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE weights SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE "weightGoals" SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE "activeEnergy" SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE categories SET user_id = :'new_user' WHERE user_id = 'default';
UPDATE distribution SET user_id = :'new_user' WHERE user_id = 'default';
