DROP TABLE IF EXISTS automation_webhook_deliveries;

ALTER TABLE automation_webhooks
    DROP COLUMN IF EXISTS secret_ciphertext;

DELETE FROM drizzle.__drizzle_migrations
WHERE hash = 'ca3ad2768a96bb6a1cbe234de32ed4f081e95867f6ebf71f80ef8d861ec3de6a'
  AND created_at = 1787173200000;
