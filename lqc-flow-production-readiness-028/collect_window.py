"""Provider-independent window collection core. A caller supplies a read transport."""
import importlib.util
import time
from pathlib import Path

path = Path(__file__).resolve().parent.parent / "spot-ui-010-b/c5/collect-increment.py"
spec = importlib.util.spec_from_file_location("spot_increment", path)
increment = importlib.util.module_from_spec(spec)
spec.loader.exec_module(increment)


def collect_window(read, plan, *, source_id, source_version, clock=time.time):
    """Return provenance and a C5-compatible journal only after a complete window."""
    if not all(isinstance(value, str) and value.strip() for value in (source_id, source_version)):
        raise ValueError("Source identity required")
    if (plan["chain"] != 97 or plan["maxUsd"] != 0
            or plan["last"] - plan["first"] != 9
            or plan["maxRequests"] != 13 or plan["maxCu"] != 280):
        raise ValueError("Invalid local window scope")
    rows = [dict(event="scope", plan=dict(plan), chain=97, pool=increment.c4.PAIR, topic=increment.c4.TOPIC)]
    attempts = 0
    units = 0

    def request(method, params):
        nonlocal attempts, units
        cost = increment.c4.CU.get(method)
        if cost is None or attempts >= plan["maxRequests"] or units + cost > plan["maxCu"]:
            raise ValueError("Request budget exceeded")
        attempts += 1
        units += cost
        rows.append(dict(event="attempt", attempt=attempts, method=method, planned_cu=units))
        return read(method, params)

    increment.collect(request, lambda **row: rows.append(row), plan, clock=clock)
    rows.append(dict(event="complete", attempts=attempts))
    return {"sourceId": source_id, "sourceVersion": source_version, "journal": rows}
