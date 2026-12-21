import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../errors.ts';
import { firstErrorLine, powershellRequest } from '../process/powershell.ts';
import type { ProcessRunner } from '../process/run-process.ts';
import { INPUT_SCRIPT, type InputAction } from './input-script.ts';
import { ScreenUnavailableError } from './screen-capturer.ts';

export interface InputSender {
  send(event: InputAction): Promise<void>;
}

const INPUT_UNAVAILABLE_EXIT = 3;
const INPUT_TIMEOUT_MS = 20_000;
const INPUT_MAX_OUTPUT = 1024 * 1024;

/**
 * Remote input (click / move / drag / scroll / key / type) through Windows
 * PowerShell + SendInput (no extra installs). The event is fully validated
 * before it gets here; every value goes to the script through the environment.
 */
export function createPowerShellInputSender(
  runner: ProcessRunner,
  opts: { timeoutMs?: number; maxOutputBytes?: number } = {},
): InputSender {
  const timeoutMs = opts.timeoutMs ?? INPUT_TIMEOUT_MS;
  const maxOutputBytes = opts.maxOutputBytes ?? INPUT_MAX_OUTPUT;
  return {
    async send(event: InputAction) {
      const env: Record<string, string> = { PCR_ACTION: event.type };
      switch (event.type) {
        case 'click':
          env['PCR_X1'] = String(event.x);
          env['PCR_Y1'] = String(event.y);
          env['PCR_BUTTON'] = event.button ?? 'left';
          env['PCR_DOUBLE'] = event.double ? '1' : '0';
          break;
        case 'move':
          env['PCR_X1'] = String(event.x);
          env['PCR_Y1'] = String(event.y);
          break;
        case 'drag':
          env['PCR_X1'] = String(event.fromX);
          env['PCR_Y1'] = String(event.fromY);
          env['PCR_X2'] = String(event.toX);
          env['PCR_Y2'] = String(event.toY);
          break;
        case 'scroll':
          env['PCR_X1'] = String(event.x);
          env['PCR_Y1'] = String(event.y);
          env['PCR_DELTA'] = String(event.deltaY);
          break;
        case 'key':
          env['PCR_KEY'] = event.key;
          break;
        case 'keys':
          env['PCR_KEYS'] = event.keys.join(',');
          break;
        case 'type':
          env['PCR_TEXT'] = event.text;
          break;
      }
      const r = await runner.run(powershellRequest(INPUT_SCRIPT, { env, timeoutMs, maxOutputBytes }));
      if (r.timedOut) throw new ApiError(500, 'input_failed', 'Input timed out');
      if (r.exitCode === INPUT_UNAVAILABLE_EXIT) {
        throw new ScreenUnavailableError(firstErrorLine(r.stderr));
      }
      if (r.exitCode !== 0) {
        throw new ApiError(500, 'input_failed', `Input failed (exit ${r.exitCode}): ${firstErrorLine(r.stderr)}`);
      }
    },
  };
}

export class InputService {
  readonly #sender: InputSender;
  readonly #log: FastifyBaseLogger | undefined;

  constructor(sender: InputSender, opts: { log?: FastifyBaseLogger } = {}) {
    this.#sender = sender;
    this.#log = opts.log;
  }

  async send(event: InputAction): Promise<void> {
    try {
      await this.#sender.send(event);
    } catch (err) {
      if (err instanceof ScreenUnavailableError) {
        throw new ApiError(409, 'screen_unavailable', 'The screen is locked or asleep');
      }
      if (err instanceof ApiError) throw err;
      this.#log?.error({ err }, 'pc: input failed');
      throw new ApiError(500, 'input_failed', 'Could not send input to the PC');
    }
  }
}
