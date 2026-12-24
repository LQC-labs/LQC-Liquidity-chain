#!/usr/bin/env python3
import json, sys
from pathlib import Path
expected = set(["testDeadlineLegacyBefore()","testDeadlineLegacyEqual()","testDeadlineLegacyAfter()","testDeadlineSpaceBefore()","testDeadlineSpaceEqual()","testDeadlineSpaceAfter()","testDeadlinePermitMaximumAndExclusiveExpiry()","testDeadlinePermitRejects121AndZeroLifetime()","testDeadlineGuardianCannotRecoverAtEquality()","testDeadlineExpiredBundlePreservesBothGates()"])
data = json.loads(Path(sys.argv[1]).read_text())
if len(data) != 1 or not next(iter(data)).endswith(":DeadlineBoundaryTest"):
    raise SystemExit("Unexpected suite")
rows = next(iter(data.values()))["test_results"]
if set(rows) != expected or any(row.get("status") != "Success" for row in rows.values()):
    raise SystemExit("Deadline test inventory or result mismatch")
print(json.dumps({"stage":"118-I-01.3-A-1","pass":len(rows),"fail":0,"cases":sorted(rows),"liveDeployment":"NOT_RUN"}, indent=2))
