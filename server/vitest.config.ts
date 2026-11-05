import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 20000,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://taxi:taxi@localhost:5432/taxi_test',
      JWT_SECRET: 'test-secret-test-secret-test-secret',
      NODE_ENV: 'test',
      SMS_PROVIDER: 'console',
    },
  },
});
