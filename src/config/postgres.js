import { Pool } from "pg";

// pg reads PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE.
export const pool = new Pool({ connectionTimeoutMillis: 5000 });
