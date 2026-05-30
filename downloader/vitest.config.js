import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 覆盖率配置
    coverage: {
      provider: 'v8',
      // 下载器 src/ 覆盖率。共享模块 shared/ 的覆盖率通过 test:coverage:shared 单独查看。
      include: ['src/**/*.js'],
      exclude: ['src/index.js', '**/node_modules/**'],
      reportsDirectory: './coverage',
      reportOnFailure: true,
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 75,
        statements: 80,
      },
    },

    // 按目录分组项目
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.js'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.js'],
          environment: 'node',
          testTimeout: 30000,
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.test.js'],
          environment: 'node',
          testTimeout: 120000,
        },
      },
    ],
  },
});
