import { defineConfig } from 'vitest/config';

// App.tsx and the screens are JSX; the hook tests render them against a tiny fake React
// (src/testing/hookRuntime.ts), so the JSX runtime is a mock too.
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  define: { __DEV__: false },
  test: { include: ['src/**/*.test.{ts,tsx}'] },
});
