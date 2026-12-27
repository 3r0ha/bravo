import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Интеграционные тесты делят одну тестовую БД — файлы запускаем по очереди.
    fileParallelism: false,
  },
});
