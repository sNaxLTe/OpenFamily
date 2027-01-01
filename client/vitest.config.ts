import { defineConfig } from 'vitest/config';

// The client suites are pure TypeScript/helpers tests. Keep them independent
// from the Vite PWA plugins and from the server PostgreSQL configuration.
export default defineConfig({
    test: {
        include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
        environment: 'node',
        fileParallelism: true,
    },
});
