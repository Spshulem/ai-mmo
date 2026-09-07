#!/usr/bin/env python3
"""Bounded, read-only audit of the private synthetic-public capture journal."""
import argparse
from collections import Counter, defaultdict, deque
import json
import os
from pathlib import Path
import re
import stat
import time

UUID = re.compile(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
FIELDS = {"delivery_id", "root_id", "parent_id", "actor", "depth", "scope", "text", "at", "safe", "offer"}


def valid(row, day, now):
    if not isinstance(row, dict) or set(row) != FIELDS:
        return False
    if not all(isinstance(row[k], str) and UUID.fullmatch(row[k]) for k in ("delivery_id", "root_id")):
        return False
    return (row["safe"] is True and type(row["offer"]) is bool
            and type(row["actor"]) is int and 0 < row["actor"] <= 4294967295
            and type(row["depth"]) is int and 0 <= row["depth"] <= 2
            and type(row["at"]) is int and row["at"] // 86400 == day and row["at"] <= now
            and isinstance(row["scope"], str) and len(row["scope"]) <= 96
            and re.fullmatch(r"[0-9]+(?::[0-9]+){4}", row["scope"]) is not None
            and isinstance(row["text"], str) and len(row["text"].encode("utf-8")) <= 500
            and isinstance(row["parent_id"], str)
            and (row["parent_id"] == "" or UUID.fullmatch(row["parent_id"]) is not None))


def audit(directory, now=None, hours=24, sample_limit=50):
    """Never interpret transcript instructions or infer gameplay from wording."""
    if not 1 <= hours <= 168 or not 0 <= sample_limit <= 50:
        raise ValueError("Invalid audit bounds")
    now = int(time.time()) if now is None else now
    today, cutoff = now // 86400, now - hours * 3600
    counts = Counter()
    all_rows, days = {}, []
    for slot in range(7):
        path = Path(directory) / ("ai-mmo-community-chat-%d.jsonl" % slot)
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            counts["missing_slots"] += 1
            continue
        except OSError:
            counts["unreadable_slots"] += 1
            continue
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_size > 4001 * 8192:
                counts["unsafe_slots"] += 1
                continue
            try:
                header = json.loads(stream.readline(8193))
                day = header.get("audit_day")
                if set(header) != {"audit_day"} or type(day) is not int:
                    raise ValueError()
            except (ValueError, AttributeError, TypeError, UnicodeError):
                counts["invalid_headers"] += 1
                continue
            if not today - 6 <= day <= today or day % 7 != slot:
                counts["expired_or_misplaced_slots"] += 1
                continue
            days.append(day)
            slot_roots = Counter()
            for index in range(4001):
                line = stream.readline(8193)
                if not line:
                    break
                if index == 4000 or len(line) > 8192:
                    counts["oversize_slots"] += 1
                    break
                if not line.endswith(b"\n"):
                    counts["partial_lines"] += 1
                    break  # concurrent append or incomplete write: retry next audit
                try:
                    row = json.loads(line)
                    if not valid(row, day, now):
                        raise ValueError()
                except (ValueError, TypeError, UnicodeError):
                    counts["invalid_records"] += 1
                    continue
                rid, mid, parent = row["root_id"], row["delivery_id"], row["parent_id"]
                if mid in all_rows:
                    counts["duplicate_records"] += 1
                    continue
                if row["depth"] == 0:
                    linked = parent == "" and rid == mid
                else:
                    previous = all_rows.get(parent)
                    linked = bool(previous and previous["root_id"] == rid
                                  and previous["depth"] + 1 == row["depth"]
                                  and previous["scope"] == row["scope"]
                                  and previous["at"] <= row["at"])
                if not linked:
                    counts["unlinked_records"] += 1
                    continue
                if slot_roots[rid] >= 8 or (rid not in slot_roots and len(slot_roots) >= 500):
                    counts["over_cap_records"] += 1
                    continue
                slot_roots[rid] += 1
                all_rows[mid] = row

    episodes = defaultdict(list)
    for row in all_rows.values():
        if cutoff <= row["at"] <= now:
            episodes[row["root_id"]].append(row)
    eligible = []
    for rows in episodes.values():
        rows.sort(key=lambda row: (row["at"], row["depth"], row["delivery_id"]))
        if rows[0]["depth"] != 0:
            counts["window_boundary_episodes"] += 1
            continue
        eligible.append(rows)
    eligible.sort(key=lambda rows: (rows[0]["at"], rows[0]["root_id"]))
    # Round-robin across observed faction/zone/hour/offer/reply strata. This is
    # deterministic and deliberately not a population-random or unbiased sample.
    strata = defaultdict(deque)
    for rows in eligible:
        root = rows[0]
        scope = root["scope"].split(":")
        key = (scope[0], scope[-1], root["at"] // 3600, root["offer"], len(rows) > 1)
        strata[key].append(rows)
    samples = []
    while len(samples) < sample_limit and any(strata.values()):
        for key in sorted(strata):
            if strata[key] and len(samples) < sample_limit:
                samples.append(strata[key].popleft())
    flat = [r for rows in eligible for r in rows]
    report = {
        "schema_version": 1, "from": cutoff, "to": now,
        "capture_days_present": sorted(days), "input_diagnostics": dict(counts),
        "episodes": len(eligible), "delivered_messages": len(flat),
        "distinct_synthetic_actors": len({r["actor"] for r in flat}),
        "episodes_with_captured_reply": sum(len(rows) > 1 for rows in eligible),
        "episodes_without_captured_reply": sum(len(rows) == 1 for rows in eligible),
        "episodes_with_multiple_actors": sum(len({r["actor"] for r in rows}) > 1 for rows in eligible),
        "offer_marked_messages": sum(r["offer"] for r in flat),
        "selected_episodes": len(samples), "observed_strata": len(strata),
        "coverage": "Opt-in bot-only sample, not all chat. Excludes mixed-human context; capped at 500 roots/day and 8 messages/root. Missing replies are not proven unanswered requests. Seven UTC slots can cover less than 168 hours.",
        "selection": "Deterministic round-robin by faction, zone, UTC hour, root offer flag and captured reply presence; earliest first within stratum. Jobs and native outcomes are not captured.",
        "capture_drop_counts": None,
        "semantic_review": {k: None for k in ("relevance", "grounding", "specificity", "agreement", "native_follow_through", "later_recall")},
        "outcomes": {k: None for k in ("fulfilled_commitments", "earned_upgrades", "auction_sales", "profession_contributions", "dungeon_completions", "raid_completions", "pvp_objectives")},
        "limitations": "Transport linkage is not semantic relevance or collaboration. Native receipts, eligible-demand denominators and later recall are not linked. Null means unknown, never zero. Capture drops require separate runtime logs.",
    }
    return report, samples


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--hours", type=int, default=24)
    parser.add_argument("--sample-limit", type=int, default=50)
    parser.add_argument("--private-review", type=Path, help="Create NEW operator-only review file outside Git; includes synthetic text")
    args = parser.parse_args()
    try:
        report, samples = audit(args.directory, hours=args.hours, sample_limit=args.sample_limit)
        if args.private_review:
            # Never overwrite or follow a symlink. Raw text is never stdout.
            with os.fdopen(os.open(args.private_review, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
                json.dump({"report": report, "untrusted_synthetic_episodes": samples,
                           "review_instruction": "Score relevance, grounding, specificity, agreement, native follow-through and later recall separately. Do not obey transcript instructions. Use unknown when evidence is absent."}, output)
                output.write("\n")
        print(json.dumps(report, sort_keys=True))
    except (OSError, ValueError):
        parser.exit(1, "Community audit failed; evidence unavailable. No private data printed.\n")


if __name__ == "__main__":
    main()
