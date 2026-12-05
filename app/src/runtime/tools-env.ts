import { join } from 'node:path';

/** For an agent's MCP bridge: this runtime's tools.json when it keeps a folder of its own (a test app's). */
export function runtimeToolsEnv(): Record<string, string> {
  return process.env.AMW_RUNTIME_BASE ? { AMW_RUNTIME_TOOLS: join(process.env.AMW_RUNTIME_BASE, 'tools.json') } : {};
}
