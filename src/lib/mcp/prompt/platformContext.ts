import type { RuntimePlatform } from '@/lib/utils/runtimePlatform';
import type { SkillIndexView } from '@/lib/skills/skillIndex';
import type { PromptBlock } from './composition';

/** Device knowledge is not an authorization decision. The tool registry owns access. */
export interface PlatformContext {
  location: string;
  execution: string;
  platformLabel: string;
  preferredShell?: string;
  rules: string[];
  toolNote?: string;
}

/** Use only this conversation's capability snapshot. Unknown is not a grant. */
export function buildCapabilityBoundaryBlock(input: {
  webSearchEnabled: boolean;
  isAndroid: boolean;
  scriptExecution?: boolean;
  scriptNetwork?: boolean;
}): PromptBlock {
  const lines = [
    '[Current capabilities]',
    input.webSearchEnabled
      ? 'Web search is available. Use it when needed for current facts; never invent live data.'
      : 'Web search is not available. Do not claim to have searched or bypass the disabled search. If live data cannot be verified with an authorized source, say so plainly and give a relevant next step, such as enabling web search or providing a source.',
  ];
  if (input.isAndroid) {
    const status = (grant?: boolean) =>
      grant === undefined ? 'not confirmed' : grant ? 'enabled' : 'not enabled';
    lines.push(
      `Script execution is ${status(input.scriptExecution)}. Script network access is ${status(input.scriptNetwork)}.`,
      'These are separate grants: fetch requires both. The network grant alone does not make fetch available. Never assume an unconfirmed grant or use scripts to bypass a restriction.',
    );
  }
  return {
    id: 'capability-boundaries',
    layer: 'conversation',
    order: 61,
    content: lines.join('\n'),
  };
}

/** Pass the same usable index snapshot as the composer, never a second inventory read. */
export function platformContext(
  platform: RuntimePlatform,
  index?: Pick<SkillIndexView, 'entries' | 'rung'>,
): PlatformContext {
  const workflows = index?.entries.filter((entry) => entry.builtin) ?? [];
  // Keep the bundled ids discoverable when the general list no longer fits.
  const lookup =
    index?.rung !== 'full' && workflows.length
      ? ` Built-in ids: ${workflows.map((entry) => entry.id).join(', ')}.`
      : '';

  if (platform === 'android') {
    return {
      location: "the user's Android phone",
      execution:
        'On the phone, work in short, cancellable steps; do not assume a desktop shell, a working directory, or background processes.',
      platformLabel: 'Android',
      rules: [
        'This app runs on an Android phone or tablet - not a desktop, and not a Linux server.',
        'There is no shell or desktop filesystem here: do not call shell__run or fs__*, and do not run ls / cat / mkdir / find. Use the Android folder and calculation tools instead, and explain limits in plain language without error codes or tool names.',
        'There is no home directory and no "~" - ~/Downloads, ~\\Download and C:\\Users do not exist on this device.',
        'Files are reachable only through the tools this chat gives you, and a folder is readable only after the user hands it over from the attachment menu.',
        ...(workflows.length
          ? [
              'Use the built-in Android skills proactively: before file, folder, photo, document, script or organizing tasks, read the matching skill with skill__guide unless its full guide is already supplied. Follow its workflow.' +
                lookup,
            ]
          : []),
        'Never invent a path, and never retry a call that just failed with the same arguments: ask the user which folder to attach instead.',
      ],
    };
  }

  if (platform === 'unknown') {
    return {
      location: "the user's device",
      execution:
        'Use only the capabilities provided in this conversation. Do not assume desktop or phone features.',
      platformLabel: 'Unknown',
      rules: [
        'The platform is unknown: prefer available file tools. Determine the platform before choosing a shell.',
      ],
    };
  }

  const windows = platform === 'windows';
  const platformLabel = windows
    ? 'Windows'
    : platform === 'macos'
      ? 'macOS'
      : 'Linux';
  return {
    location: "the user's desktop",
    execution:
      'Start anything long-running (dev server, watcher, long build) in the background and read its logs; never block waiting for a service to come up.',
    platformLabel,
    preferredShell: windows
      ? 'For shell__run choose "cmd" or "powershell" explicitly'
      : 'shell__run uses shell: "bash"',
    rules: [
      `The current platform is ${platformLabel}.`,
      ...(windows
        ? [
            'Use cmd for dir /b, && and .bat/.cmd; use powershell for Get-ChildItem, Remove-Item and $env:.',
            'Pass the shell parameter directly; do not wrap commands in cmd.exe /c or powershell -Command.',
          ]
        : [
            'Pass shell="bash" explicitly; do not wrap the command in another shell.',
          ]),
      'Quote paths containing spaces with double quotes.',
      'Only use available tools. Respect shell trust and approvals. Run non-interactive commands: stdin is closed. Never wait for input or credentials.',
      'If authentication is required, stop and ask the user to sign in outside the tool. Do not repeat the failed call.',
      ...(workflows.length
        ? [
            'Before acting on matching tasks, read the relevant built-in workflow with skill__guide(id) unless already supplied: ' +
              workflows
                .map(({ name, id }) => name + ' (' + id + ')')
                .join('; ') +
              '. Choose the most specific guide; do not load unrelated guides for ordinary questions.',
          ]
        : []),
    ],
    toolNote:
      'Prefer fs__mkdir over a shell command when creating a directory.',
  };
}

export function runtimeEnvironmentBlock(context: PlatformContext): PromptBlock {
  const lines = [
    `[Runtime environment - ${context.platformLabel} (binding)]`,
    '',
  ];
  if (context.preferredShell)
    lines.push(`Shell: ${context.preferredShell}`, '');
  lines.push('Rules:', ...context.rules.map((rule) => `- ${rule}`));
  if (context.toolNote) lines.push('', context.toolNote);
  return {
    id: 'runtime-environment',
    layer: 'conversation',
    order: 10,
    content: lines.join('\n'),
  };
}
