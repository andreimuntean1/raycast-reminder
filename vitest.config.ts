import { defineConfig } from "vitest/config";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Never touch the real ~/Library store during tests; isolate to a temp dir.
    env: {
      RAYCAST_REMINDER_SUPPORT_DIR: join(tmpdir(), "raycast-reminder-tests"),
    },
    // The store + lock live at fixed paths; running test files in parallel would
    // race on that shared state. Keep files sequential.
    fileParallelism: false,
  },
});
