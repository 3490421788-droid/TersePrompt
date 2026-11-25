const CN_DEV_SYNONYMS: Array<[RegExp, string[]]> = [
  [/登录|鉴权|认证|权限/, ["auth", "login", "session", "token", "jwt", "guard"]],
  [/限流|速率|防刷|熔断/, ["rate", "limit", "throttle", "middleware", "guard"]],
  [/缓存|持久化/, ["cache", "store", "redis", "memory"]],
  [/扫描|目录|上下文/, ["scan", "scanner", "context", "tree", "ignore"]],
  [/提示词|精炼|澄清|反问/, ["prompt", "refine", "refiner", "clarify", "engine"]],
  [/测试|单测|验证/, ["test", "spec", "vitest", "jest"]],
  [/配置|环境|变量/, ["config", "env", "settings", "options"]],
  [/接口|路由|服务|服务端/, ["api", "route", "router", "server", "controller", "handler", "mcp"]],
  [/数据库|表|模型|迁移/, ["db", "database", "schema", "model", "prisma", "drizzle", "migration"]],
  [/日志|监控|报错|错误/, ["log", "logger", "error", "exception", "middleware"]],
  [/命令行|终端/, ["cli", "args", "command", "bin"]],
];

export function normalizeRawInput(rawInput: string): string {
  return rawInput.replace(/\r\n/g, "\n").trim();
}

/**
 * Extracts ASCII keywords + domain synonym tokens from user input to match real repository paths.
 */
export function findRelevantFiles(
  rawInput: string,
  files: string[],
  limit = 10,
): string[] {
  if (!rawInput.trim() || files.length === 0) {
    return [];
  }

  const tokens = new Set<string>();

  // ASCII identifiers and path segments
  for (const match of rawInput.toLowerCase().matchAll(/[a-z0-9_./-]{2,}/g)) {
    const token = match[0];
    tokens.add(token);
    for (const part of token.split(/[./_-]+/)) {
      if (part.length >= 2) {
        tokens.add(part);
      }
    }
  }

  // Chinese developer term expansions
  for (const [pattern, synonyms] of CN_DEV_SYNONYMS) {
    if (pattern.test(rawInput)) {
      for (const s of synonyms) {
        tokens.add(s);
      }
    }
  }

  if (tokens.size === 0) {
    return [];
  }

  const scored: Array<{ file: string; score: number }> = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    let score = 0;

    // Exact path mention gets highest priority
    if (rawInput.toLowerCase().includes(lower)) {
      score += 20;
    }

    const baseName = lower.slice(lower.lastIndexOf("/") + 1);
    for (const token of tokens) {
      if (baseName.includes(token)) {
        score += 4;
      } else if (lower.includes(token)) {
        score += 2;
      }
    }

    if (score > 0) {
      scored.push({ file, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  return scored.slice(0, limit).map((item) => item.file);
}
