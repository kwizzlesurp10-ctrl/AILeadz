#!/usr/bin/env python3
"""
Export compact JSON snapshots for the AILeadz web app (`web/data/*.json`).

Reads:
  - livebench/data/agent_data/*
  - livebench/data/displaying_names.json
  - livebench/data/hidden_agents.json
  - scripts/task_value_estimates/occupation_to_wage_mapping.json
  - scripts/task_value_estimates/value_summary.json
  - scripts/task_value_estimates/task_values.jsonl

Writes (stdlib-only, < 500 KB total):
  - web/data/benchmark-snapshot.json
  - web/data/occupations.json
  - web/data/task-values.json
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


REPO_ROOT = Path(__file__).resolve().parent.parent
AGENT_DATA_DIR = REPO_ROOT / "livebench" / "data" / "agent_data"
DISPLAYING_NAMES_PATH = REPO_ROOT / "livebench" / "data" / "displaying_names.json"
HIDDEN_AGENTS_PATH = REPO_ROOT / "livebench" / "data" / "hidden_agents.json"
TASK_ESTIMATES_DIR = REPO_ROOT / "scripts" / "task_value_estimates"
WAGE_MAPPING_PATH = TASK_ESTIMATES_DIR / "occupation_to_wage_mapping.json"
VALUE_SUMMARY_PATH = TASK_ESTIMATES_DIR / "value_summary.json"
TASK_VALUES_PATH = TASK_ESTIMATES_DIR / "task_values.jsonl"
WEB_DATA_DIR = REPO_ROOT / "web" / "data"


def read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                obj = json.loads(stripped)
                if isinstance(obj, dict):
                    rows.append(obj)
            except json.JSONDecodeError:
                continue
    return rows


def write_compact_json(path: Path, payload: Any) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text + "\n", encoding="utf-8")
    return path.stat().st_size


def build_task_values_and_sectors() -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, set[str]]]:
    raw_tasks = read_jsonl(TASK_VALUES_PATH)
    compact_tasks: list[dict[str, Any]] = []
    sector_buckets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    occupation_sectors: dict[str, set[str]] = defaultdict(set)

    for row in raw_tasks:
        task_id = str(row.get("task_id", "")).strip()
        if not task_id:
            continue
        occupation = str(row.get("occupation", "Unknown")).strip()
        sector = str(row.get("sector", "Unknown")).strip()
        hours_estimate = round(float(row.get("hours_estimate") or 0.0), 2)
        hourly_wage = round(float(row.get("hourly_wage") or 0.0), 2)
        task_value_usd = round(float(row.get("task_value_usd") or 0.0), 2)

        item = {
            "task_id": task_id,
            "occupation": occupation,
            "sector": sector,
            "hours_estimate": hours_estimate,
            "hourly_wage": hourly_wage,
            "task_value_usd": task_value_usd,
        }
        compact_tasks.append(item)
        sector_buckets[sector].append(item)
        occupation_sectors[occupation].add(sector)

    total_value = round(sum(t["task_value_usd"] for t in compact_tasks), 2)
    task_values_payload = {
        "total_tasks": len(compact_tasks),
        "total_value_usd": total_value,
        "tasks": compact_tasks,
    }

    sector_totals: list[dict[str, Any]] = []
    for sector, items in sector_buckets.items():
        s_total = round(sum(i["task_value_usd"] for i in items), 2)
        s_hours = round(sum(i["hours_estimate"] for i in items), 2)
        s_avg_val = round(s_total / len(items), 2) if items else 0.0
        s_avg_wage = round(sum(i["hourly_wage"] for i in items) / len(items), 2) if items else 0.0
        sector_totals.append(
            {
                "sector": sector,
                "task_count": len(items),
                "total_hours": s_hours,
                "total_value_usd": s_total,
                "avg_value_usd": s_avg_val,
                "avg_hourly_wage": s_avg_wage,
            }
        )
    sector_totals.sort(key=lambda s: s["total_value_usd"], reverse=True)
    return task_values_payload, sector_totals, occupation_sectors


def build_occupations(occupation_sectors: dict[str, set[str]]) -> dict[str, Any]:
    wage_mappings = read_json(WAGE_MAPPING_PATH, [])
    value_summary = read_json(VALUE_SUMMARY_PATH, {})
    breakdown_by_occ = {
        entry.get("gdpval_occupation"): entry
        for entry in value_summary.get("occupation_breakdown", [])
        if entry.get("gdpval_occupation")
    }

    occupations: list[dict[str, Any]] = []
    for entry in wage_mappings:
        occ_name = str(entry.get("gdpval_occupation", "")).strip()
        if not occ_name:
            continue
        summary = breakdown_by_occ.get(occ_name, {})
        sectors = sorted(occupation_sectors.get(occ_name, set()))
        occupations.append(
            {
                "gdpval_occupation": occ_name,
                "bls_occupation": str(entry.get("bls_occupation", occ_name)).strip(),
                "hourly_wage": round(float(entry.get("hourly_wage") or 0.0), 2),
                "confidence": str(entry.get("confidence", "medium")).strip(),
                "sector": sectors[0] if sectors else "Unknown",
                "sectors": sectors,
                "task_count": int(summary.get("task_count", 0)),
                "total_hours": round(float(summary.get("total_hours") or 0.0), 2),
                "avg_hours_per_task": round(float(summary.get("avg_hours_per_task") or 0.0), 2),
                "total_value_usd": round(float(summary.get("total_value_usd") or 0.0), 2),
                "avg_value_per_task": round(float(summary.get("avg_value_per_task") or 0.0), 2),
            }
        )

    occupations.sort(key=lambda o: o["hourly_wage"], reverse=True)
    return {
        "count": len(occupations),
        "occupations": occupations,
    }


def build_benchmark_snapshot(
    task_values_payload: dict[str, Any],
    sector_totals: list[dict[str, Any]],
    occupation_count: int,
) -> dict[str, Any]:
    value_summary = read_json(VALUE_SUMMARY_PATH, {})
    display_names = read_json(DISPLAYING_NAMES_PATH, {})
    hidden_agents = set(read_json(HIDDEN_AGENTS_PATH, []))

    pool_tasks = task_values_payload["tasks"]
    pool_by_id = {t["task_id"]: t for t in pool_tasks}
    pool_total_value = float(task_values_payload["total_value_usd"])

    agents: list[dict[str, Any]] = []
    if AGENT_DATA_DIR.exists():
        for agent_dir in sorted(AGENT_DATA_DIR.iterdir()):
            if not agent_dir.is_dir():
                continue
            sig = agent_dir.name
            balance_rows = read_jsonl(agent_dir / "economic" / "balance.jsonl")
            if not balance_rows:
                continue
            first = balance_rows[0]
            latest = balance_rows[-1]

            completions = read_jsonl(agent_dir / "economic" / "task_completions.jsonl")
            evals = read_jsonl(agent_dir / "work" / "evaluations.jsonl")

            unique_tasks: dict[str, dict[str, Any]] = {}
            for row in completions:
                tid = row.get("task_id")
                if tid:
                    unique_tasks[tid] = row

            scores = [
                float(e["evaluation_score"])
                for e in evals
                if e.get("evaluation_score") is not None
            ]
            avg_eval_score = round(sum(scores) / len(scores), 4) if scores else None

            total_wall_clock_seconds = round(
                sum(float(c.get("wall_clock_seconds") or 0.0) for c in unique_tasks.values()),
                2,
            )
            total_wall_clock_hours = round(total_wall_clock_seconds / 3600.0, 4)

            initial_balance = round(float(first.get("balance") or 0.0), 4)
            current_balance = round(float(latest.get("balance") or 0.0), 4)
            net_worth = round(float(latest.get("net_worth") or current_balance), 4)
            total_work_income = round(float(latest.get("total_work_income") or 0.0), 4)
            total_token_cost = round(float(latest.get("total_token_cost") or 0.0), 4)
            net_profit_usd = round(total_work_income - total_token_cost, 4)
            pct_change = (
                round(((current_balance - initial_balance) / initial_balance) * 100.0, 2)
                if initial_balance > 0
                else 0.0
            )
            profit_margin_pct = (
                round((net_profit_usd / total_work_income) * 100.0, 2)
                if total_work_income > 0
                else 0.0
            )
            roi_multiple = (
                round(total_work_income / total_token_cost, 2)
                if total_token_cost > 0
                else 0.0
            )
            pay_rate_per_hour = (
                round(total_work_income / total_wall_clock_hours, 2)
                if total_wall_clock_hours > 0
                else 0.0
            )

            paid_task_ids = {
                tid for tid, row in unique_tasks.items() if float(row.get("money_earned") or 0.0) > 0
            }
            attempted_pool_ids = set(unique_tasks.keys()) & set(pool_by_id.keys())
            untapped_tasks = [t for t in pool_tasks if t["task_id"] not in paid_task_ids]
            untapped_value = round(sum(t["task_value_usd"] for t in untapped_tasks), 2)

            agents.append(
                {
                    "signature": sig,
                    "display_name": display_names.get(sig, sig),
                    "hidden": sig in hidden_agents,
                    "survival_status": str(latest.get("survival_status", "unknown")),
                    "initial_balance": initial_balance,
                    "current_balance": current_balance,
                    "net_worth": net_worth,
                    "pct_change": pct_change,
                    "total_work_income": total_work_income,
                    "total_token_cost": total_token_cost,
                    "net_profit_usd": net_profit_usd,
                    "profit_margin_pct": profit_margin_pct,
                    "roi_multiple": roi_multiple,
                    "num_tasks": len(unique_tasks),
                    "paid_tasks": len(paid_task_ids),
                    "pool_attempted_tasks": len(attempted_pool_ids),
                    "avg_eval_score": avg_eval_score,
                    "eval_count": len(scores),
                    "total_wall_clock_seconds": total_wall_clock_seconds,
                    "total_wall_clock_hours": total_wall_clock_hours,
                    "pay_rate_per_hour": pay_rate_per_hour,
                    "untapped_pool_tasks": len(untapped_tasks),
                    "untapped_pool_value_usd": untapped_value,
                }
            )

    agents.sort(key=lambda a: a["current_balance"], reverse=True)

    task_values_list = [t["task_value_usd"] for t in pool_tasks]
    pool_summary = {
        "total_tasks": len(pool_tasks),
        "total_value_usd": round(
            float(value_summary.get("total_value_usd") or pool_total_value), 2
        ),
        "average_value_per_task": round(
            float(value_summary.get("average_value_per_task") or (pool_total_value / len(pool_tasks) if pool_tasks else 0.0)),
            2,
        ),
        "min_value_usd": round(
            float(value_summary.get("min_value_usd") or (min(task_values_list) if task_values_list else 0.0)),
            2,
        ),
        "max_value_usd": round(
            float(value_summary.get("max_value_usd") or (max(task_values_list) if task_values_list else 0.0)),
            2,
        ),
        "occupation_count": occupation_count,
        "sector_count": len(sector_totals),
    }

    return {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "agent_count": len(agents),
        "pool_summary": pool_summary,
        "sector_totals": sector_totals,
        "agents": agents,
    }


def main() -> None:
    task_values_payload, sector_totals, occupation_sectors = build_task_values_and_sectors()
    occupations_payload = build_occupations(occupation_sectors)
    benchmark_payload = build_benchmark_snapshot(
        task_values_payload=task_values_payload,
        sector_totals=sector_totals,
        occupation_count=occupations_payload["count"],
    )

    sizes = {
        "benchmark-snapshot.json": write_compact_json(
            WEB_DATA_DIR / "benchmark-snapshot.json", benchmark_payload
        ),
        "occupations.json": write_compact_json(
            WEB_DATA_DIR / "occupations.json", occupations_payload
        ),
        "task-values.json": write_compact_json(
            WEB_DATA_DIR / "task-values.json", task_values_payload
        ),
    }

    total_bytes = sum(sizes.values())
    print(f"Exported web snapshots to {WEB_DATA_DIR}:")
    for name, size in sizes.items():
        print(f"  - {name}: {size} bytes")
    print(f"  Total generated: {total_bytes} bytes ({total_bytes / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
