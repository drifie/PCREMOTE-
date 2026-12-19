import { UnsafeArgumentError } from './quote.ts';

/** What goes into the Task Scheduler task. Everything else is fixed policy (see buildTaskXml). */
export interface TaskDefinition {
  /** `DOMAIN\user` of the current user — the task runs only as this user, only at this user's logon. */
  userId: string;
  /** Program Task Scheduler starts (the hidden launcher host, wscript.exe). */
  command: string;
  /** Its arguments as one command-line string (already quoted). */
  arguments: string;
  workingDirectory: string;
  description: string;
}

/** Characters XML 1.0 can't carry at all (control chars other than tab / CR / LF). */
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;

export function escapeXml(value: string): string {
  if (XML_INVALID.test(value)) throw new UnsafeArgumentError('value contains characters that cannot be stored in XML');
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * The Task Scheduler definition (schema 1.2, Windows 7+):
 * - trigger: logon of this user only; principal: this user, interactive token (needs the desktop for screen peek and
 *   clipboard), `LeastPrivilege` (no admin, no UAC prompt), no stored password.
 * - runs forever (no execution time limit), also on battery, starts late if a logon was missed, one instance only.
 * - `RestartOnFailure` is only a backstop for a failed launch; restart-on-crash is done by the supervisor.
 */
export function buildTaskXml(def: TaskDefinition): string {
  const e = escapeXml;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>${e(def.userId)}</Author>
    <Description>${e(def.description)}</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${e(def.userId)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${e(def.userId)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>6</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>10</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${e(def.command)}</Command>
      <Arguments>${e(def.arguments)}</Arguments>
      <WorkingDirectory>${e(def.workingDirectory)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`.replace(/\n/g, '\r\n');
}

/** schtasks /XML wants the file the way Task Scheduler exports it: UTF-16 LE with a byte-order mark. */
export function encodeTaskXml(xml: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]);
}
