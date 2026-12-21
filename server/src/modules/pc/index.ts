import { spawn as nodeSpawn } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import type { ModuleContext, SectionModule } from '../../shared/types.ts';
import { ActionRunner } from './actions/action-runner.ts';
import { ActionCatalog } from './actions/catalog.ts';
import { registerActionRoutes } from './actions/routes.ts';
import { createPowerShellClipboard, type ClipboardBackend } from './clipboard/clipboard-backend.ts';
import { ClipboardService } from './clipboard/clipboard-service.ts';
import { registerClipboardRoutes } from './clipboard/routes.ts';
import { installErrorHandler } from './errors.ts';
import { killProcessTree, type KillTree } from './process/kill-tree.ts';
import { createProcessRunner, type ManagedProcessRunner, type ProcessRunner, type SpawnFn } from './process/run-process.ts';
import { registerScreenRoutes } from './screen/routes.ts';
import { createPowerShellScreenCapturer, type ScreenCapturer } from './screen/screen-capturer.ts';
import { InputService, createPowerShellInputSender, type InputSender } from './screen/input-service.ts';
import { ScreenService } from './screen/screen-service.ts';
import { registerStatusRoutes } from './status/routes.ts';
import { StatusService, defaultProbes, type StatusProbes, type StatusServiceOptions } from './status/status-service.ts';

/**
 * pc section — routes are mounted under /api/pc.
 *   Wave B: GET /status, GET /screen, GET /actions + POST /actions/:id/run, GET/PUT /clipboard.
 *
 * Every side effect is injectable. Tests must pass fakes for `runner`, `spawn`, `killTree`,
 * `screen` and `clipboard` so nothing real (lock, clipboard writes, captures) ever happens.
 */
export interface PcModuleDeps {
  /** Runs short-lived programs (nvidia-smi, PowerShell probes, foreground actions). */
  runner?: ProcessRunner;
  /** Starts background actions (and is used by the default runner / tree killer). */
  spawn?: SpawnFn;
  killTree?: KillTree;
  /** Replace some or all status probes. */
  statusProbes?: Partial<StatusProbes>;
  status?: StatusServiceOptions;
  screen?: ScreenCapturer;
  inputSender?: InputSender;
  clipboard?: ClipboardBackend;
  /** Monotonic ms clock for durations. */
  now?: () => number;
  /** Called once the services exist (tests, later waves). */
  onReady?: (services: PcServices) => void;
}

export interface PcServices {
  status: StatusService;
  screen: ScreenService;
  input: InputService;
  actions: ActionRunner;
  clipboard: ClipboardService;
}

function isManaged(r: ProcessRunner): r is ManagedProcessRunner {
  return typeof (r as Partial<ManagedProcessRunner>).killAll === 'function';
}

export function createPcModule(deps: PcModuleDeps = {}): SectionModule {
  const spawn: SpawnFn = deps.spawn ?? (nodeSpawn as SpawnFn);
  const killTree: KillTree = deps.killTree ?? ((child) => killProcessTree(child, spawn));
  const runners = new Set<ProcessRunner>();
  const actionRunners = new Set<ActionRunner>();

  return {
    name: 'pc',
    async register(app: FastifyInstance, ctx: ModuleContext) {
      const runner = deps.runner ?? createProcessRunner({ spawn, killTree, ...(deps.now ? { now: deps.now } : {}) });
      runners.add(runner);

      const statusOpts: StatusServiceOptions = deps.status ?? {};
      const probes: StatusProbes = { ...defaultProbes(runner, statusOpts), ...deps.statusProbes };
      const catalog = new ActionCatalog(ctx.config.quickActions);
      for (const p of catalog.problems) {
        ctx.log.warn({ index: p.index, id: p.id, reason: p.reason }, 'pc: quick action in config.json skipped');
      }

      const services: PcServices = {
        status: new StatusService(probes, statusOpts),
        screen: new ScreenService(deps.screen ?? createPowerShellScreenCapturer(runner), { log: ctx.log }),
        input: new InputService(deps.inputSender ?? createPowerShellInputSender(runner), { log: ctx.log }),
        actions: new ActionRunner({
          catalog,
          runner,
          spawn,
          killTree,
          bus: ctx.bus,
          log: ctx.log,
          ...(deps.now ? { now: deps.now } : {}),
        }),
        clipboard: new ClipboardService(deps.clipboard ?? createPowerShellClipboard(runner), ctx.bus, { log: ctx.log }),
      };
      actionRunners.add(services.actions);

      installErrorHandler(app);
      registerStatusRoutes(app, services.status);
      registerScreenRoutes(app, services.screen, services.input);
      registerActionRoutes(app, services.actions);
      registerClipboardRoutes(app, services.clipboard);
      deps.onReady?.(services);
    },
    async stop() {
      for (const a of actionRunners) a.stop();
      actionRunners.clear();
      for (const r of runners) if (isManaged(r)) r.killAll();
      runners.clear();
    },
  };
}

const pcModule: SectionModule = createPcModule();

export default pcModule;
