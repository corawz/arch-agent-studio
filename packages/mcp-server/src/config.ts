/**
 * Runtime configuration from CLI flags and environment variables.
 * Secrets are only ever read from the environment and never echoed.
 */
import path from "node:path";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4747;
export const TOKEN_ENV = "ARCH_PREVIEW_TOKEN";
export const MIN_TOKEN_LENGTH = 16;

export interface ServerConfig {
  previewEnabled: boolean;
  host: string;
  port: number;
  /** Extra host names the preview answers to (e.g. the public name of an authenticated reverse proxy). */
  allowedHosts: string[];
  /** Preview access token (from the environment only). Undefined = no token required. */
  token?: string;
  exportDir: string;
  /** Built viewer page the preview hosts read-only; undefined = the build inside this repository/package. */
  viewerDir?: string;
  help: boolean;
}

export class ConfigError extends Error {}

export const HELP_TEXT = `arch-agent-mcp — architectural modeling MCP server (stdio) with a read-only preview bridge

Options (environment variable in brackets):
  --host <addr>        preview bind address        [ARCH_PREVIEW_HOST]  default ${DEFAULT_HOST} (loopback only)
  --port <n>           preview port, 0 = any free  [ARCH_PREVIEW_PORT]  default ${DEFAULT_PORT}
  --no-preview         do not start the preview    [ARCH_PREVIEW=off]
  --preview-token      require an access token for the preview. The token VALUE is read from
                       ${TOKEN_ENV} (at least ${MIN_TOKEN_LENGTH} characters); never pass it on the command line.
  --allowed-hosts <a,b> extra host names the preview answers to, e.g. the public name of an authenticated
                       reverse proxy in front of it  [ARCH_PREVIEW_ALLOWED_HOSTS]  default none
  --viewer-dir <dir>   built viewer page to host at the preview's root URL  [ARCH_VIEWER_DIR]
                       default: packages/viewer/dist next to this package (run "npm run build:viewer" first)
  --export-dir <dir>   only directory export_scene may write into  [ARCH_EXPORT_DIR]  default ./arch-exports
  --help

The preview is read-only: GET /healthz, GET /api/state, GET /api/trace and a WebSocket at /ws,
plus the static viewer page at / when a viewer build is present.
`;

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

function parsePort(raw: string, source: string): number {
  if (!/^\d{1,5}$/.test(raw) || Number(raw) > 65535) throw new ConfigError(`${source}: port must be an integer 0..65535`);
  return Number(raw);
}

/** Host name of a Host/Origin authority, lower-cased, without the port ("[::1]:80" -> "[::1]"). */
export function hostNameOf(authority: string): string {
  const a = authority.trim().toLowerCase();
  if (a.startsWith("[")) return a.slice(0, a.indexOf("]") + 1);
  return a.split(":")[0] ?? "";
}

export function parseConfig(argv: string[], env: Record<string, string | undefined>, cwd = process.cwd()): ServerConfig {
  let host = env.ARCH_PREVIEW_HOST?.trim() || DEFAULT_HOST;
  let port = env.ARCH_PREVIEW_PORT?.trim() ? parsePort(env.ARCH_PREVIEW_PORT.trim(), "ARCH_PREVIEW_PORT") : DEFAULT_PORT;
  let previewEnabled = !/^(off|0|false|no)$/i.test(env.ARCH_PREVIEW?.trim() ?? "");
  let exportDir = env.ARCH_EXPORT_DIR?.trim() || "arch-exports";
  let allowedRaw = env.ARCH_PREVIEW_ALLOWED_HOSTS ?? "";
  let viewerDir = env.ARCH_VIEWER_DIR?.trim() || "";
  let requireToken = false, help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const value = (): string => {
      const v = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (v === undefined || v === "") throw new ConfigError(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--host": host = value().trim(); break;
      case "--port": port = parsePort(value().trim(), "--port"); break;
      case "--allowed-hosts": allowedRaw = value(); break;
      case "--no-preview": previewEnabled = false; break;
      case "--export-dir": exportDir = value(); break;
      case "--viewer-dir": viewerDir = value(); break;
      case "--preview-token":
        // Deliberately a switch: a value on the command line would be visible in the process list.
        if (eq !== -1) throw new ConfigError(`--preview-token takes no value; put the token in the ${TOKEN_ENV} environment variable`);
        requireToken = true;
        break;
      case "--help": case "-h": help = true; break;
      default: throw new ConfigError(`unknown option ${flag.startsWith("-") ? flag : "(positional argument)"}; see --help`);
    }
  }
  if (!host || /[\s/]/.test(host)) throw new ConfigError("--host must be a hostname or IP address");

  const allowedHosts = allowedRaw.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (allowedHosts.some((h) => /[\s/:@]/.test(h) && !/^\[[0-9a-f:]+\]$/.test(h))) {
    throw new ConfigError("--allowed-hosts takes bare host names separated by commas (no scheme, port or path)");
  }

  const token = env[TOKEN_ENV];
  if (requireToken && !token) throw new ConfigError(`--preview-token was given but ${TOKEN_ENV} is not set`);
  if (token !== undefined && token !== "" && token.length < MIN_TOKEN_LENGTH) {
    throw new ConfigError(`${TOKEN_ENV} must be at least ${MIN_TOKEN_LENGTH} characters`);
  }
  return {
    previewEnabled, host, port, allowedHosts, exportDir: path.resolve(cwd, exportDir), help,
    ...(token ? { token } : {}),
    ...(viewerDir ? { viewerDir: path.resolve(cwd, viewerDir) } : {}),
  };
}
