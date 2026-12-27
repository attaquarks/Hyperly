-- Migration 5 (down): revert ONLY what app-settings-providers.sql created.
-- Dropping the providers index is implicit with the table.
DROP TABLE IF EXISTS providers;
DROP TABLE IF EXISTS app_settings;
