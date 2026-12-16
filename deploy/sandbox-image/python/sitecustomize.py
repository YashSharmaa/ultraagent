"""Python's start-up hook in the code machine (decision HX55).

DuckDB reads no environment variable for its thread count, and starts one
thread per CPU it sees, which under gVisor can be the host's. When a program
first imports duckdb, this sets the default connection's threads, and the
default for every `duckdb.connect()` that names none, from DUCKDB_THREADS (the
runner sets it from the machine's CPU quota). It costs nothing until duckdb is
imported, and nothing else is touched.
"""

import importlib.abc
import importlib.util
import os
import sys


class _DuckDBThreads(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path=None, target=None):
        if name != "duckdb":
            return None
        sys.meta_path.remove(self)
        spec = importlib.util.find_spec("duckdb")
        if spec is None or spec.loader is None:
            return spec
        original = spec.loader.exec_module

        def exec_module(module):
            original(module)
            threads = os.environ.get("DUCKDB_THREADS", "")
            if not threads.isdigit() or int(threads) < 1:
                return
            connect = module.connect

            def connect_with_threads(database=":memory:", read_only=False, config=None, **kwargs):
                config = dict(config or {})
                config.setdefault("threads", int(threads))
                return connect(database, read_only=read_only, config=config, **kwargs)

            module.connect = connect_with_threads
            try:
                module.default_connection().execute(f"SET threads TO {int(threads)}")
            except Exception:
                pass

        spec.loader.exec_module = exec_module
        return spec


if os.environ.get("DUCKDB_THREADS"):
    sys.meta_path.insert(0, _DuckDBThreads())
