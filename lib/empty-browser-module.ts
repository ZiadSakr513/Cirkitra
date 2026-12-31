/**
 * Browser-safe placeholder for Node-only builtins referenced by Emscripten's
 * dead Node.js branches (for example inside @mujoco/mujoco/mujoco.js).
 * Turbopack resolves these specifiers for the browser only via next.config.ts.
 */
export {};
