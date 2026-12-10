// Trade-completion planner (STRATEGY §6): pace toward >= 20 round trips without forcing trades. Pure.
// Only the entry threshold may relax, and never below policy.entry_threshold_floor; gates and risk never relax.
import { IMMUTABLE, type PolicyParams } from "@/contracts/policy";
import { PACE_PER_SESSION, PILOT_SESSIONS, THRESHOLD_RELAX_PER_TRADE } from "./params";

export interface PlannerInput {
  completed: number; // completed round trips so far (reconciled from FILL activities)
  sessionsRemaining: number; // pilot sessions left, including the current one
  openPositions: number; // trades in flight (count toward pace)
  sessionIndex: number; // 1-based pilot session index (1 = Mon 14 Dec); 0 = before the pilot
}

export interface PlannerStatus {
  sessionIndex: number;
  paceTargetPrevClose: number; // cumulative target at the previous session's close
  paceTargetThisClose: number;
  actual: number; // completed
  inFlight: number; // completed + open
  deficit: number; // max(0, paceTargetPrevClose - inFlight)
  remainingToTarget: number;
  neededPerRemainingSession: number;
  onPace: boolean;
  detail: string;
}

const nonNegInt = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.floor(x)) : 0);

export function plannerStatus(inp: PlannerInput): PlannerStatus {
  const idx = Math.min(PILOT_SESSIONS, nonNegInt(inp.sessionIndex));
  const completed = nonNegInt(inp.completed);
  const open = nonNegInt(inp.openPositions);
  const remainingSessions = nonNegInt(inp.sessionsRemaining);
  const prev = PACE_PER_SESSION * Math.max(0, idx - 1);
  const thisClose = PACE_PER_SESSION * idx;
  const inFlight = completed + open;
  const deficit = Math.max(0, prev - inFlight);
  const remainingToTarget = Math.max(0, IMMUTABLE.completedTradeTarget - completed);
  const needed = remainingSessions > 0 ? Math.ceil(remainingToTarget / remainingSessions) : remainingToTarget;
  return {
    sessionIndex: idx,
    paceTargetPrevClose: prev,
    paceTargetThisClose: thisClose,
    actual: completed,
    inFlight,
    deficit,
    remainingToTarget,
    neededPerRemainingSession: needed,
    onPace: deficit === 0,
    detail: `session ${idx}/${PILOT_SESSIONS}: target by prev close ${prev}, by this close ${thisClose}; completed ${completed} + open ${open} = ${inFlight}; deficit ${deficit}; ${remainingToTarget} to go over ${remainingSessions} sessions`,
  };
}

export interface EffectiveThreshold {
  theta: number;
  base: number;
  floor: number;
  deficit: number;
  detail: string;
}

/** theta_eff = max(floor, base - 0.02 x deficit). Never below the floor, never above the base. */
export function effectiveThreshold(policy: PolicyParams, planner: Pick<PlannerStatus, "deficit">): EffectiveThreshold {
  const base = policy.entry_threshold;
  const floor = Math.min(policy.entry_threshold_floor, base);
  const deficit = nonNegInt(planner.deficit);
  const raw = base - THRESHOLD_RELAX_PER_TRADE * deficit;
  const theta = Math.round(Math.min(base, Math.max(floor, raw)) * 1e6) / 1e6;
  return {
    theta,
    base,
    floor,
    deficit,
    detail: `theta = max(floor ${floor}, base ${base} - ${THRESHOLD_RELAX_PER_TRADE} x deficit ${deficit}) = ${theta}`,
  };
}
