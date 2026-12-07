"""Bootstrap loaded automatically by Python because the launcher puts this folder on PYTHONPATH.

It installs the tracer agent, then hands over to any other sitecustomize module that
this one shadows, so the interpreter behaves exactly as it would without the tracer.
"""
import os
import sys

_here = os.path.dirname(os.path.abspath(__file__))

try:
    from tracer import agent as _tracer_agent

    _tracer_agent.install()
except Exception as _exc:  # never stop the backend from starting
    sys.stderr.write("[tracer] failed to start agent: %r\n" % (_exc,))


def _chain_next_sitecustomize():
    import importlib.machinery
    import importlib.util

    try:
        search = [p for p in sys.path if os.path.abspath(p or ".") != _here]
        spec = importlib.machinery.PathFinder.find_spec("sitecustomize", search)
        if spec is not None and spec.origin and os.path.dirname(os.path.abspath(spec.origin)) != _here:
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
    except Exception as exc:
        sys.stderr.write("[tracer] could not run the original sitecustomize: %r\n" % (exc,))


_chain_next_sitecustomize()
