"""Run one portable offline review on explicitly synthetic evidence."""

import argparse
import json
from pathlib import Path

import capacity_evidence
import integrated_evidence
import intent_evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tool", choices=("intent", "capacity", "integrated"))
    parser.add_argument("fixture", type=Path)
    args = parser.parse_args()
    report = {"tool": args.tool, "source": "SYNTHETIC", "bsc97E2e": {"status": "BLOCKED"}}
    try:
        fixture = intent_evidence.decode(args.fixture.read_bytes())
        profile = json.loads(Path(__file__).with_name("profile.json").read_bytes())
        if args.tool == "intent":
            result = intent_evidence.correlate(fixture, profile)
        elif args.tool == "capacity":
            result = capacity_evidence.review_fixture(fixture)
        else:
            result = integrated_evidence.correlate(fixture, profile)
        checks = [x["status"] for x in result.get("checks", {}).values()]
        if args.tool == "integrated":
            checks = [result["normalizedLifecycle"]["status"]]
        report.update(status=integrated_evidence.combine(checks), result=result)
    except (OSError, ValueError, TypeError, AttributeError, KeyError) as error:
        report.update(status="FAIL", reason=str(error))
    print(json.dumps(report, indent=2))
    return int(report["status"] == "FAIL")


if __name__ == "__main__":
    raise SystemExit(main())
