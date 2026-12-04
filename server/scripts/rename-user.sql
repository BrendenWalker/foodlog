-- Claim the legacy "default" partition as another user id (run once).
-- Works in DBeaver / any SQL client. Change 'brenden' to your user name everywhere,
-- then configure FOODLOG_SYNC_SECRETS=brenden:<token> (same name).

UPDATE meta SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE mutations SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE foods SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE "foodComponents" SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE entries SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE targets SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE weights SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE "weightGoals" SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE "activeEnergy" SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE categories SET user_id = 'brenden' WHERE user_id = 'default';
UPDATE distribution SET user_id = 'brenden' WHERE user_id = 'default';
