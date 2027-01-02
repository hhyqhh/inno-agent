# Safety

**English** | [简体中文](./SAFETY.zh-CN.md)

## Local single-user status

Inno Agent is a single-user personal learning workbench, not a multi-tenant production service. It does not provide multi-account authentication, tenant isolation, or horizontal scaling. Review this notice before running commands, enabling plugins, or connecting messaging channels.

## Capabilities that carry real risk

Depending on your configuration, Inno Agent can:

- execute model-generated shell commands (`bash`) and interactive terminal commands (Practice Lab);
- read, write, and edit files inside configured workspaces (and allowed paths);
- load third-party extensions/plugins and MCP servers;
- access the network (provider APIs, web search, literature review, Content Hub, IM channels);
- observe and control the local desktop screen when `computer-use` is enabled (on by default in the desktop app, off by default on standalone server/CLI deployments).

Incorrect model output, misconfiguration, prompt injection inside untrusted files/web pages, bugs, or untrusted plugins can modify or delete files, expose credentials, or trigger unintended side effects on the host machine.

## Permission layer vs. OS sandbox limitations

Inno Agent provides two independent controls (details: [permissions-and-sandbox.md](./docs/features/permissions-and-sandbox.md)):

- **Permission layer (`pi-permission-system`)** decides whether to ask before calling a tool (`default` / `auto` / `yolo`). Hard `deny` rules block listed dangerous commands (such as `sudo *`, `rm -rf /`, `rm -rf ~`, `mkfs *`, `dd *`, `shutdown`, `reboot`), sensitive file patterns (such as `~/.ssh/*`, `~/.aws/*`, `*.env`, `*.pem`, `*.key`), and writes to Git metadata (`.git/`, `.gitmodules`, `.gitattributes`). In headless flows (scheduled jobs, IM channels, non-streaming APIs), `ask` fails closed to deny.
- **OS sandbox (`--sandbox`)** restricts `bash` subprocesses via `sandbox-exec` (macOS) or `bubblewrap` (Linux) and applies Node-layer path policies to `read`/`write`/`edit`. It is **off by default**. When explicitly requested, the CLI and Agent Worker refuse to start a session if the sandbox extension cannot load.

Approval does not bypass sandbox boundaries, and sandboxing/approval prompts **do not guarantee absolute isolation**. Even correctly enforced restrictions cannot protect files, credentials, or networks that the process is explicitly permitted to access. Do not rely on Inno Agent as the sole security boundary for untrusted workloads.

## Responsible use

- Run with the least privileges and narrowest workspace scope required.
- Enable `--sandbox` and keep `default` permission mode when working with unfamiliar repositories or external content.
- Never place sensitive credentials or irreplaceable personal files in workspaces accessible to the agent; keep backups.
- Keep `config.json` (which stores provider API keys and channel/bridge tokens) private; do not commit it or share screenshots/logs containing secrets.
- When subagents are enabled, `models.json` can also contain provider credentials. Check legacy copies after removing a provider, and revoke any exposed keys at the provider. See [managed plugin settings](./docs/architecture/agent-and-plugins.md).
- Review third-party skills, presets, MCP servers, and proposed commands/UI actions before approving them.
- In `computer-use` mode, verify side-effecting action approval cards carefully and grant macOS Accessibility / Screen Recording permissions only if you intend to use desktop control.

## No warranty or liability

Inno Agent is provided without warranty under the [MIT License](./LICENSE). Use it at your own risk. To the maximum extent permitted by applicable law, the authors and contributors are not responsible for system damage, file loss, credential disclosure, or other harm resulting from use of the software.
