# Setting up Tracer on a new machine

This guide is written for Claude Code to follow, step by step, with the person whose machine it is.
To use it, open Claude Code in an empty folder and say:

> Follow SETUP.md from the Tracer repo (github.com/prabhat-bhartola/tracer) to set up Tracer on this machine.

When everything is done you will have three things running:

| What | Address | tmux session |
|---|---|---|
| Tracer (collector and UI) | http://127.0.0.1:7070 | `tracer` |
| bajrang (Django backend, running through Tracer) | http://127.0.0.1:8000 | `bajrang` |
| mobile_dairy_web (Angular frontend) | http://localhost:4200 | `frontend` |

## Rules for Claude while following this guide

- **Do one step at a time.** Run the step's **Check** before moving on. If a check fails, fix it or ask; don't skip ahead.
- **Never write, guess or copy secrets.** bajrang's `.env` holds database passwords and keys. Only the person puts it in place, getting it from a teammate. Don't print its values. Never commit it.
- **Sign-ins, passwords and `sudo` belong to the person.** If a command needs a password (`sudo`, git over SSH, `claude` login), give them the command to run themselves, then continue when they say it's done.
- **Don't touch the database.** Don't run `migrate`, `flush`, `loaddata` or any command that writes. The `.env` usually points at a shared staging database.
- **Don't change the code in the three repos** to make setup work. If something seems to need a code change, stop and ask.
- **Don't skip work silently.** If a step can't be done on this machine (for example on macOS or Windows), say so and explain what's different.

## Step 0: what the person needs first

Ask the person to confirm each of these:

1. **Claude Code is installed and signed in.** If they're reading this through Claude, it is. Tracer uses the same `claude` command, with the same account and plan, for its summaries and its Claude panel.
2. **Access to the repos:**
   - `git@github.com:prabhat-bhartola/tracer.git` (Tracer)
   - `git@ssh.bitbucket.org:padekaramit/bajrang.git` (backend)
   - `git@ssh.bitbucket.org:padekaramit/mobile_dairy_web.git` (frontend)

   They'll need SSH keys added to GitHub and Bitbucket.
3. **A copy of bajrang's `.env` from a teammate.** The keys it needs are: `SECRET_KEY`, `DEBUG`, `ALLOWED_HOSTS`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `LOG_SQL`, `FCM_API_KEY`, `LAKSHMAN_BASE_URL`, `ROUTE_VIA_LAKSHMAN`.
4. **The operating system.** Tracer is used on Ubuntu Linux:
   - **macOS** should mostly work: use Homebrew instead of apt in step 2. The stop script's `fuser` behaves differently there, so stop the processes by hand if it fails.
   - **Windows:** use WSL (Ubuntu) and follow the Linux steps inside it.

**Check:**
```bash
claude --version
```
```bash
ssh -T git@github.com
```
```bash
ssh -T git@bitbucket.org
```
The two `ssh` commands should greet the user by name. They exit with an error code even on success, which is normal.

## Step 1: choose the folder layout

The three repos must sit **side by side in one parent folder**, because the start script looks for them there:

```
<parent>/
  endpoint-tracer/
  bajrang/
  mobile_dairy_web/
```

Ask the person where the parent folder should go. `~/repositories` is a good default. Use that path wherever this guide says `<parent>`.

## Step 2: install system packages

Ubuntu or Debian (the person runs this, because it needs `sudo`):

```bash
sudo apt update && sudo apt install -y git tmux psmisc build-essential libpq-dev libpangoft2-1.0-0 libpango-1.0-0 libffi-dev
```

- `tmux` runs the three servers.
- `psmisc` provides `fuser`, which the stop script uses.
- `libpq-dev` is for psycopg.
- The pango libraries are for WeasyPrint (PDFs in bajrang).

You also need two runtimes:

- **Python 3.11.** bajrang runs on 3.11.18. If `python3.11 --version` fails, install it with pyenv (`pyenv install 3.11.18`) or the deadsnakes PPA (`sudo apt install python3.11 python3.11-venv python3.11-dev`). Don't change the system's default `python3`.
- **Node.js 22 and npm**, for Angular 19. If `node --version` isn't v22, install it with nvm (`nvm install 22`).

**Check:**
```bash
tmux -V && fuser -V 2>&1 | head -1 && python3.11 --version && node --version && npm --version
```
If Python came from pyenv, use its full path instead of `python3.11`, for example `~/.pyenv/versions/3.11.18/bin/python`.

## Step 3: clone the repos

```bash
cd <parent>
git clone git@github.com:prabhat-bhartola/tracer.git endpoint-tracer
git clone git@ssh.bitbucket.org:padekaramit/bajrang.git
git clone git@ssh.bitbucket.org:padekaramit/mobile_dairy_web.git
```

The Tracer folder **must** be named `endpoint-tracer`. Ask the person which branch of bajrang and mobile_dairy_web to use. If they don't know, stay on the default branch.

**Check:** all three folders exist in `<parent>`.

## Step 4: set up the backend (bajrang)

```bash
cd <parent>/bajrang
python3.11 -m venv venv
venv/bin/pip install --upgrade pip
venv/bin/pip install -r requirements.txt
```

Then the person copies the `.env` they got from a teammate to `<parent>/bajrang/.env`. Wait for them. Only check that the file exists, and that it has the keys listed in step 0, without printing the values:

```bash
grep -o '^[A-Z_]*=' .env
```

**Check** (Django loads its settings without starting the server; it doesn't touch the database):
```bash
venv/bin/python manage.py check
```

If `pip install` fails on a package, the error usually names a missing system library. Install it the way step 2 does (the person runs the `sudo` part), then retry. Don't edit `requirements.txt`.

## Step 5: set up the frontend (mobile_dairy_web)

```bash
cd <parent>/mobile_dairy_web
npm install
```

`src/environments/environment.ts` already points at `http://localhost:8000/`, which is the backend running through Tracer. Don't change it.

**Check:** `npm install` finishes without errors (warnings are fine), and `npx ng version` prints Angular 19.

## Step 6: set up Tracer

Tracer's collector has its own small venv. Its only package is psycopg, used to run EXPLAIN on queries. Everything else is the Python standard library.

```bash
cd <parent>/endpoint-tracer
python3.11 -m venv venv
venv/bin/pip install "psycopg[binary]"
chmod +x bin/tracer scripts/*.sh
```

How Tracer finds the tools it uses:
- **Claude Code.** Tracer runs `claude` for summaries, comments and the Claude panel. It finds it on `PATH`, or at `~/.local/bin/claude`. If it's somewhere else, set `TRACER_CLAUDE_BIN` to its full path (for example in `~/.bashrc`). It uses the person's own Claude sign-in, and usage counts toward their plan. No API key is needed.
- **VS Code (optional).** The VS Code icons open files with the `code` command. It's found on `PATH`, or at `/snap/bin/code`, or wherever `TRACER_CODE_BIN` points. Without it, everything works except those icons.

The backend's code isn't changed. `tracer run` loads Tracer into the backend's process when it starts.

**Check** (the second command uses a tiny amount of the person's Claude plan):
```bash
bin/tracer --help
```
```bash
claude -p "Reply with just: ok" --output-format json
```
The second command should print JSON containing `"ok"`. If it says the person isn't signed in, ask them to run `claude` once and sign in.

## Step 7: start everything

```bash
<parent>/endpoint-tracer/scripts/start_tracer.sh --lines
```

- `--lines` also records every line that ran and the values it set. That's what turns on the Walkthrough tab, the debugger panel and ghost mode. It makes requests slower; leave it out for SQL-only tracing.
- The script starts three tmux sessions: `tracer`, `bajrang`, `frontend`. It refuses to start one whose port (7070, 8000, 4200) is already in use.

**Check:**
```bash
ss -ltn | grep -E ':(7070|8000|4200) '
```
All three ports should be listening. The frontend can take a minute to compile. If one is missing, look at its session's output with `tmux capture-pane -pt bajrang | tail -40` (or `tracer`, `frontend`) and fix the error shown.

## Step 8: check it end to end

1. Ask the person to open http://127.0.0.1:7070 (Tracer) and http://localhost:4200 (the app), then log in to the app and click around.
2. Requests should appear live in Tracer's request list.
3. Open one request. Its overview should start showing a "What this API does" summary within a minute or so: that confirms the Claude connection.
4. With `--lines`, the Walkthrough tab and the code viewer should work.

Hold **Right Shift** in Tracer to see all the keyboard shortcuts.

**Check:** a request appears in Tracer, and an AI summary shows up for it.

## Step 9: stopping and restarting

```bash
<parent>/endpoint-tracer/scripts/stop_tracer.sh
```

This stops all three servers and closes their tmux sessions. To restart, run step 7 again.

- After pulling changes to Tracer's **UI** (`tracer/ui/`), reloading the browser page is enough.
- After pulling changes to the **collector** (`tracer/collector/`, `tracer/agent.py`), stop and start again.

To look at a server's live output:
```bash
tmux attach -t bajrang
```
Detach again with Ctrl-b d.

## Troubleshooting

| Problem | What to do |
|---|---|
| "Port … is already in use" | Something else is on 7070, 8000 or 4200. `stop_tracer.sh` stops whatever is listening there. Check first with `ss -ltnp 'sport = :8000'` so you don't stop something unrelated by surprise. |
| No requests appear in Tracer | The backend must be started through Tracer (the `bajrang` session does this). Start the `tracer` session before `bajrang`; the script waits a second for this. |
| Summaries say the `claude` CLI wasn't found | Set `TRACER_CLAUDE_BIN` to the output of `which claude`, then stop and start again. |
| Summaries fail with a sign-in or usage-limit error | The person runs `claude` once to sign in, or waits for their plan's limit to reset. |
| bajrang fails with a database error | The `.env` values are wrong, or the person's network can't reach the database (VPN or IP allow-list). Ask the person; don't change settings. |
| EXPLAIN buttons fail | Tracer's venv needs psycopg (step 6). It connects with the database settings from bajrang, read-only. |
| The VS Code icons do nothing | Install VS Code's `code` command, or set `TRACER_CODE_BIN`. |

## Where to read more

- [README.md](README.md): what Tracer does and every option (`TRACER_*` environment variables).
- [ARCHITECTURE.md](ARCHITECTURE.md): how it works inside.
- [DECISIONS.md](DECISIONS.md): the behaviours that must stay as they are when changing Tracer.
