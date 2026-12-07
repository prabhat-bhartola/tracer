"""Command line entry point.

    python -m tracer serve [--port 7070]
    python -m tracer run [--collector URL] [--no-calls] -- <command that starts the backend>
"""
import argparse
import os
import shutil
import sys

TOOL_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOOT_DIR = os.path.join(TOOL_ROOT, "tracer", "boot")


def cmd_run(args):
    command = args.command
    if command and command[0] == "--":
        command = command[1:]
    if not command:
        sys.exit("usage: tracer run -- python manage.py runserver")
    env = dict(os.environ)
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = os.pathsep.join(p for p in (BOOT_DIR, TOOL_ROOT, existing) if p)
    env["TRACER_COLLECTOR"] = args.collector
    env["TRACER_PROJECT_ROOT"] = os.path.realpath(args.project_root or os.getcwd())
    if args.app:
        env["TRACER_APP"] = args.app
    if args.no_calls:
        env["TRACER_CALLS"] = "0"
    if args.lines:
        env["TRACER_LINES"] = "1"
    executable = shutil.which(command[0]) or command[0]
    sys.stderr.write("[tracer] launching: %s\n" % " ".join(command))
    os.execvpe(executable, command, env)


def cmd_serve(args):
    from tracer.collector.server import serve

    serve(host=args.host, port=args.port, data_dir=args.data_dir)


def main(argv=None):
    parser = argparse.ArgumentParser(prog="tracer", description="Endpoint tracer for Django backends")
    sub = parser.add_subparsers(dest="cmd", required=True)

    run = sub.add_parser("run", help="start the backend with the tracing agent loaded")
    run.add_argument("--collector", default=os.environ.get("TRACER_COLLECTOR", "http://127.0.0.1:7070"))
    run.add_argument("--project-root", help="only functions under this folder appear in call trees (default: cwd)")
    run.add_argument("--app", help="name shown in the UI (default: project folder name)")
    run.add_argument("--no-calls", action="store_true", help="record SQL only, skip the call tree (faster)")
    run.add_argument("--lines", action="store_true",
                     help="also record every executed line and the values it set (enables walkthroughs; slower)")
    run.add_argument("command", nargs=argparse.REMAINDER)
    run.set_defaults(func=cmd_run)

    serve = sub.add_parser("serve", help="start the collector and web UI")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=7070)
    serve.add_argument("--data-dir", default=os.path.join(TOOL_ROOT, "data"))
    serve.set_defaults(func=cmd_serve)

    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
