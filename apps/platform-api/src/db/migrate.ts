import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const client = postgres(url, { max: 1, prepare: false });
try {
  await migrate(drizzle(client), {
    migrationsFolder: fileURLToPath(
      new URL("../../migrations", import.meta.url),
    ),
  });
} finally {
  await client.end();
}
