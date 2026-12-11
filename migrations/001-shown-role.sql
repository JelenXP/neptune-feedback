-- 2026-12-11: the role other people see, for a developer shown as a contributor.
ALTER TABLE users ADD COLUMN shown_role TEXT CHECK (shown_role IN ('user', 'contributor', 'developer'));
