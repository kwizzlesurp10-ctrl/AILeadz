import rawBenchmarkSnapshot from "../../data/benchmark-snapshot.json";
import rawOccupations from "../../data/occupations.json";
import { toMicroUsd } from "../x402/config";
import type { OccupationRecord } from "./valuation";

export interface BenchmarkAgentMetric {
  signature: string;
  display_name: string;
  hidden: boolean;
  survival_status: string;
  initial_balance: number;
  current_balance: number;
  net_worth: number;
  pct_change: number;
  total_work_income: number;
  total_token_cost: number;
  net_profit_usd: number;
  profit_margin_pct: number;
  roi_multiple: number;
  num_tasks: number;
  paid_tasks: number;
  pool_attempted_tasks: number;
  avg_eval_score: number;
  eval_count: number;
  total_wall_clock_seconds: number;
  total_wall_clock_hours: number;
  pay_rate_per_hour: number;
  untapped_pool_tasks: number;
  untapped_pool_value_usd: number;
}

export interface SectorTotalMetric {
  sector: string;
  task_count: number;
  total_hours: number;
  total_value_usd: number;
  avg_value_usd: number;
  avg_hourly_wage: number;
}

interface BenchmarkSnapshotFile {
  generated_at: string;
  agent_count: number;
  pool_summary: {
    total_tasks: number;
    total_value_usd: number;
    average_value_per_task: number;
    min_value_usd: number;
    max_value_usd: number;
    occupation_count: number;
    sector_count: number;
  };
  sector_totals: SectorTotalMetric[];
  agents: BenchmarkAgentMetric[];
}

interface OccupationsFile {
  count: number;
  occupations: OccupationRecord[];
}

const snapshot = rawBenchmarkSnapshot as unknown as BenchmarkSnapshotFile;
const occupationsData = rawOccupations as unknown as OccupationsFile;

export interface BenchmarkYieldInput {
  sector?: string;
  agent?: string;
  minMarginPct?: number;
  includeHidden?: boolean;
  topN?: number;
}

export interface BenchmarkYieldResult {
  generatedAt: string;
  filtersApplied: {
    sector: string | null;
    agent: string | null;
    minMarginPct: number | null;
    includeHidden: boolean;
    topN: number | null;
  };
  poolSummary: {
    totalTasks: number;
    totalValueUsd: number;
    totalValueMicroUsd: number;
    averageValuePerTaskUsd: number;
    minValueUsd: number;
    maxValueUsd: number;
    occupationCount: number;
    sectorCount: number;
    totalLiveBenchAgents: number;
    matchedAgentCount: number;
    thrivingAgentCount: number;
    totalNetProfitUsd: number;
    totalTokenCostUsd: number;
    avgProfitMarginPct: number;
    avgPayRatePerHourUsd: number;
    maxUntappedPoolValueUsd: number;
    filteredSectorValueUsd: number | null;
    filteredSectorTasks: number | null;
  };
  sectorTotals: SectorTotalMetric[];
  agents: BenchmarkAgentMetric[];
  untappedOccupations: OccupationRecord[];
}

export function analyzeBenchmarkYield(input: BenchmarkYieldInput = {}): BenchmarkYieldResult {
  const sectorFilter = input.sector?.trim() || null;
  const agentFilter = input.agent?.trim() || null;
  const minMarginPct =
    typeof input.minMarginPct === "number" && Number.isFinite(input.minMarginPct)
      ? input.minMarginPct
      : null;
  const includeHidden = input.includeHidden !== false;
  const topN =
    typeof input.topN === "number" && Number.isFinite(input.topN) && input.topN > 0
      ? Math.trunc(input.topN)
      : null;

  let agents = [...snapshot.agents];
  if (!includeHidden) {
    agents = agents.filter((a) => !a.hidden);
  }
  if (agentFilter) {
    const lowerAgent = agentFilter.toLowerCase();
    agents = agents.filter(
      (a) =>
        a.signature.toLowerCase().includes(lowerAgent) ||
        a.display_name.toLowerCase().includes(lowerAgent)
    );
  }
  if (minMarginPct !== null) {
    agents = agents.filter((a) => a.profit_margin_pct >= minMarginPct);
  }

  agents.sort((a, b) => b.net_profit_usd - a.net_profit_usd);
  if (topN !== null) {
    agents = agents.slice(0, topN);
  }

  let sectorTotals = [...snapshot.sector_totals];
  let occupations = [...occupationsData.occupations];

  if (sectorFilter) {
    const lowerSector = sectorFilter.toLowerCase();
    sectorTotals = sectorTotals.filter((s) => s.sector.toLowerCase().includes(lowerSector));
    occupations = occupations.filter(
      (o) =>
        o.sector.toLowerCase().includes(lowerSector) ||
        o.sectors.some((sec) => sec.toLowerCase().includes(lowerSector))
    );
  }

  occupations.sort((a, b) => b.total_value_usd - a.total_value_usd);
  const untappedOccupations = topN !== null ? occupations.slice(0, topN) : occupations;

  const matchedAgentCount = agents.length;
  const thrivingAgentCount = agents.filter((a) => a.survival_status === "thriving").length;
  const totalNetProfitUsd = Number(
    agents.reduce((sum, a) => sum + a.net_profit_usd, 0).toFixed(4)
  );
  const totalTokenCostUsd = Number(
    agents.reduce((sum, a) => sum + a.total_token_cost, 0).toFixed(4)
  );
  const avgProfitMarginPct =
    matchedAgentCount > 0
      ? Number(
          (agents.reduce((sum, a) => sum + a.profit_margin_pct, 0) / matchedAgentCount).toFixed(2)
        )
      : 0;
  const avgPayRatePerHourUsd =
    matchedAgentCount > 0
      ? Number(
          (agents.reduce((sum, a) => sum + a.pay_rate_per_hour, 0) / matchedAgentCount).toFixed(2)
        )
      : 0;
  const maxUntappedPoolValueUsd =
    matchedAgentCount > 0
      ? Number(Math.max(...agents.map((a) => a.untapped_pool_value_usd)).toFixed(2))
      : snapshot.pool_summary.total_value_usd;

  const filteredSectorValueUsd = sectorFilter
    ? Number(sectorTotals.reduce((sum, s) => sum + s.total_value_usd, 0).toFixed(2))
    : null;
  const filteredSectorTasks = sectorFilter
    ? sectorTotals.reduce((sum, s) => sum + s.task_count, 0)
    : null;

  return {
    generatedAt: snapshot.generated_at,
    filtersApplied: {
      sector: sectorFilter,
      agent: agentFilter,
      minMarginPct,
      includeHidden,
      topN,
    },
    poolSummary: {
      totalTasks: snapshot.pool_summary.total_tasks,
      totalValueUsd: snapshot.pool_summary.total_value_usd,
      totalValueMicroUsd: toMicroUsd(snapshot.pool_summary.total_value_usd),
      averageValuePerTaskUsd: snapshot.pool_summary.average_value_per_task,
      minValueUsd: snapshot.pool_summary.min_value_usd,
      maxValueUsd: snapshot.pool_summary.max_value_usd,
      occupationCount: snapshot.pool_summary.occupation_count,
      sectorCount: snapshot.pool_summary.sector_count,
      totalLiveBenchAgents: snapshot.agent_count,
      matchedAgentCount,
      thrivingAgentCount,
      totalNetProfitUsd,
      totalTokenCostUsd,
      avgProfitMarginPct,
      avgPayRatePerHourUsd,
      maxUntappedPoolValueUsd,
      filteredSectorValueUsd,
      filteredSectorTasks,
    },
    sectorTotals,
    agents,
    untappedOccupations,
  };
}
