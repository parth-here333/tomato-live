import { readConfig } from "./config/env.js";
import { createServices } from "./config/services.js";

if (import.meta.main) {
  const services = await createServices(readConfig());
  try {
    const { postgres, redis } = await services.check();
    console.log(postgres ? "PostgreSQL OK" : "PostgreSQL failed");
    console.log(redis ? "Redis OK" : "Redis failed");
    if (!postgres || !redis) process.exitCode = 1;
  } finally {
    await services.close();
  }
}
