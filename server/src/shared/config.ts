import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A button in the PC section. Only these predefined commands can be run from the phone. */
export interface QuickAction {
  id: string;
  name: string;
  /** Executable, e.g. "powershell.exe" or "C:\\tools\\backup.bat". Run WITHOUT a shell. */
  command: string;
  args: string[];
  cwd?: string;
  /** Phone asks "are you sure?" before running. */
  confirm?: boolean;
  /** Kill after this many seconds when waiting for the result (default 60). */
  timeoutSec?: number;
  /** Start it and return immediately (e.g. start a dev server) instead of waiting for it to exit. */
  background?: boolean;
}

export interface AppConfig {
  /** Where every store / cache file lives. */
  dataDir: string;
  /** HTTP + WebSocket port. */
  port: number;
  /** Bark server base URL (self-hosted bark-server or https://api.day.app). Empty = notifications disabled. */
  barkServer: string;
  /** Bark device key of the owner's iPhone. Empty = notifications disabled. */
  barkDeviceKey: string;
  ffmpegPath: string;
  ffprobePath: string;
  /** Folders the Media gallery indexes. */
  mediaFolders: string[];
  quickActions: QuickAction[];
  /**
   * Legacy Claude Code transcripts folder (~/.claude/projects/<encoded>/<id>.jsonl). Only read
   * when a test injects a custom `query` into the claude module (legacy SessionIndex history).
   */
  claudeProjectsDir?: string;
  /** OpenCode backend: executable spawned as `<command> serve` when opencodeUrl is empty. */
  opencodeCommand: string;
  /** Port for the spawned OpenCode server; 0 picks a free port. */
  opencodePort: number;
  /** Existing OpenCode server URL (e.g. "http://127.0.0.1:28894"); empty = spawn one. */
  opencodeUrl: string;
  /** HTTP basic-auth password for opencodeUrl (empty: read ~/.config/opencode/service.json). */
  opencodePassword: string;
}

export function defaultDataDir(): string {
  return process.env.PCR_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? homedir(), 'PCRemote');
}

export function defaultConfig(dataDir: string = defaultDataDir()): AppConfig {
  return {
    dataDir,
    port: 7420,
    barkServer: '',
    barkDeviceKey: '',
    ffmpegPath: 'ffmpeg',
    ffprobePath: 'ffprobe',
    mediaFolders: [join(homedir(), 'Pictures'), join(homedir(), 'Videos')],
    quickActions: [],
    opencodeCommand: 'opencode',
    opencodePort: 0,
    opencodeUrl: '',
    opencodePassword: '',
  };
}

/** Reads `<dataDir>/config.json` (optional) over the defaults. Never creates files. */
export async function loadConfig(dataDir: string = defaultDataDir()): Promise<AppConfig> {
  const base = defaultConfig(dataDir);
  try {
    const raw = JSON.parse(await readFile(join(dataDir, 'config.json'), 'utf8')) as Partial<AppConfig>;
    return { ...base, ...raw, dataDir };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return base;
    throw err;
  }
}
