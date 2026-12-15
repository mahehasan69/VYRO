ALTER TABLE storage_accounts ADD COLUMN endpoint_url TEXT NOT NULL DEFAULT '';
UPDATE storage_accounts
SET endpoint_url = 'https://' || lower(trim(namespace)) || '.s3.hf.co'
WHERE endpoint_url = '';
