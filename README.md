# Agent Desk

A local, Persian RTL dashboard for defining agents, giving each one a separate conversation, and choosing what files it can access. The app uses your existing ChatGPT sign-in in Codex CLI, or a locally installed Ollama model for text-only conversations.

## Run on Windows

1. Install Node.js 22+ and a recent [Codex CLI](https://learn.chatgpt.com/docs/cli/reference) if you want to use Codex. The desktop app alone is not the CLI.
2. In PowerShell, check sign-in with `codex.cmd login status` (or `codex login status`), and sign in with ChatGPT if needed.
3. Download `agent-desk.mjs` from the repository and run:

   ```powershell
   node .\agent-desk.mjs
   ```

4. Open [http://127.0.0.1:47321](http://127.0.0.1:47321). Create a read-only agent and try a short task using non-sensitive text.

If the dashboard cannot find an npm-installed Codex CLI, set its path in the same terminal before starting it:

```powershell
$env:AGENT_DESK_CODEX_BIN = "$(npm.cmd prefix -g)\codex.cmd"
```

## How workspace access works

- **Managed workspace:** Each Codex agent gets its own folder. The dashboard previews a selected UTF-8 text file and only copies it into that folder after confirmation.
- **Existing folder:** Pick one project folder using the Windows dialog, or paste its absolute path. Choose read-only to inspect it, or read/write to allow changes to that folder. Try write access on a copy first.
- **Permission checks:** Codex tool networking and elevation are disabled. Windows uses MXC, and a task is not sent if the required workspace check fails. Do not run the dashboard as Administrator or expose it through a public tunnel.
- **Conversation scope:** Recent context is taken from the same agent and permission setting. Codex launches an ephemeral CLI session each turn; Agent Desk chats are not listed in Codex Desktop.
- **Data:** Agent definitions, files, and chats are stored locally. In Codex mode, content needed for a response may be sent to OpenAI. Confirmed deletions permanently remove the selected message, reply, or agent and its chats from local app state; they do not delete project or workspace files.

Ollama talks to a local service on `127.0.0.1:11434`. Use a model installed locally with `OLLAMA_NO_CLOUD=1` for local-only inference. The Ollama adapter does not provide file or shell tools.

## Development

No application dependencies to install.

```sh
npm run build
npm test
npm start
```

The tests cover the local API, permission checks, and deletion. The interface and folder-picker flow were exercised in Chromium with a simulated adapter; the native Windows dialog and a complete live Codex run are not asserted by those tests.

## Pick a Codex model

Use **مدل پیش‌فرض Codex** in the connections panel, or override it in an individual
Codex agent’s editor. An agent override takes precedence over the Agent Desk default,
and a blank default lets Codex CLI choose. The selector reads the installed CLI’s
bundled, visible catalog via `codex debug models --bundled`: it does not start an
inference turn or guarantee that your account can run every listed model. Update
Codex CLI if it cannot list models. A rejected selection is reported by the normal
Codex error path; Agent Desk does not silently retry with another model.

The choice is stored with existing local Agent Desk data. Changing it does not
change which folders the agent can access, and does not erase its chats.
