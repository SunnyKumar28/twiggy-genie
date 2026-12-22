import { config } from 'dotenv';

// Neon CLI writes .env.local. Shell and hosting variables take precedence over both files.
config({ path: ['.env.local', '.env'], quiet: true });
