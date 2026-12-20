DROP TABLE IF EXISTS automation_instances_seen;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'a33339e970cbd91e04a62aaada1db938f5786f2a6ab181b29aa9e64a195892f8'
  AND created_at = 1787194800000;
