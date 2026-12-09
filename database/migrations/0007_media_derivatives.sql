-- Private derivative metadata for uploaded video previews.
ALTER TABLE media_assets ADD COLUMN thumbnail_object_key TEXT;
ALTER TABLE media_assets ADD COLUMN thumbnail_mime_type TEXT;
