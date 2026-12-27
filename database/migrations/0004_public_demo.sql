-- Ordinary evaluator accounts remain unscoped. Only server provisioning sets these.
ALTER TABLE users
  ADD COLUMN demo_id uuid,
  ADD COLUMN demo_until timestamptz,
  ADD CONSTRAINT demo_lifetime CHECK ((demo_id IS NULL) = (demo_until IS NULL));
CREATE INDEX demo_participants ON users(demo_id) WHERE demo_id IS NOT NULL;
