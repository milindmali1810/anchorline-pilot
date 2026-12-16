// Candidate score (STRATEGY §3): S = Σ w·factor, every factor in [0,1], plus hard gates. Pure.
// The score is computed and logged for every candidate, even when a gate fails.
import type { PolicyParams } from "@/contracts/policy";
import { SCORE_WEIGHTS, type AssessmentOutput, type ScoreFactors } from "@/contracts/intel";
import { ET, zonedToUtc } from "@/lib/time";
import {
  ADV_REF_USD,
  CORROBORATION_BONUS,
  CREDIBILITY_CAP,
  CREDIBILITY_CLAMP,
  EXCLUDED_EVENT_TYPES,
  FRESHNESS_TAU_MIN,
  MAGNITUDE_MULT,
  MAGNITUDE_TIERS,
  MATERIALITY_LOOKUP,
  MAX_EVENT_AGE_MIN,
  MAX_SPREAD_BPS_SCORE,
  MIN_P_BULLISH,
  OVERNIGHT_CUTOFF_ET,
  OVERNIGHT_MULT,
  RVOL_FULL,
  R_EX_FULL_PCT,
  R_EX_MAX_PCT,
  R_EX_MIN_PCT,
} from "./params";
import { IEX_SPREAD_WAIVER_ADV_USD, iexSpreadWaived } from "@/risk/limits";

export interface Gate {
  name: string;
  passed: boolean;
  detail: string;
}

export interface CandidateInputs {
  symbol: string;
  assessment: Pick<
    AssessmentOutput,
    "relevant" | "symbol" | "category" | "direction" | "materiality" | "direction_confidence" | "instructions_detected_in_text"
  >;
  sourceKey: string; // e.g. "edgar:8-K:2.02"
  evidenceVerified: boolean; // evidence quote found verbatim in the retrieved source text
  isPrimarySubject: boolean; // <= 3 tagged symbols and this ticker is the subject
  novelty: "new" | "repeat";
  contradictingBearishWithin24h: boolean;
  credibility: number; // learned Beta posterior mean for sourceKey
  corroborated: boolean; // independent second source in the cluster
  eventFirstSeenUtc: string; // first-seen time, never updated_at
  now: Date;
  session: { date: string; openUtc: string; prevCloseUtc: string };
  /** Market data; null = unavailable, which fails the related gate (fail closed). */
  market: {
    rExPct: number | null; // symbol return since event-reference price minus SPY, percent
    rvol: number | null;
    adv20Usd: number | null;
    spreadBps: number | null;
    price: number | null;
  };
  policy: PolicyParams;
}

export interface CandidateScore {
  factors: ScoreFactors;
  score: number;
  gates: Gate[];
  eligible: boolean; // every gate passed (threshold is applied by the caller via effectiveThreshold)
  overnight: boolean;
}

const clip = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
const MIN = 60_000;

export function magnitudeTier(materiality: number): "high" | "med" | "low" {
  if (materiality >= MAGNITUDE_TIERS.highMin) return "high";
  if (materiality >= MAGNITUDE_TIERS.medMin) return "med";
  return "low";
}

export function scoreCandidate(inp: CandidateInputs): CandidateScore {
  const a = inp.assessment;
  const pol = inp.policy;
  const m = inp.market;
  const gates: Gate[] = [];
  const gate = (name: string, passed: boolean, detail: string) => gates.push({ name, passed, detail });
  const symbol = inp.symbol.toUpperCase();

  // --- freshness ---
  const now = inp.now.getTime();
  const firstSeen = new Date(inp.eventFirstSeenUtc).getTime();
  const open = new Date(inp.session.openUtc).getTime();
  const prevClose = new Date(inp.session.prevCloseUtc).getTime();
  const timesOk = [now, firstSeen, open, prevClose].every(Number.isFinite);
  const overnight = timesOk && firstSeen >= prevClose && firstSeen < open;
  let ageMin = NaN;
  let freshOk = false;
  let freshDetail: string;
  if (!timesOk) freshDetail = "missing/invalid timestamps";
  else if (firstSeen > now) freshDetail = `first-seen ${inp.eventFirstSeenUtc} is in the future`;
  else if (firstSeen < prevClose) freshDetail = `first-seen ${inp.eventFirstSeenUtc} before prior close: stale`;
  else if (overnight) {
    const cutoff = zonedToUtc(inp.session.date, OVERNIGHT_CUTOFF_ET, ET).getTime();
    ageMin = Math.max(0, (now - open) / MIN);
    freshOk = now >= open && now <= cutoff;
    freshDetail = `overnight event; age from open ${ageMin.toFixed(1)} min; eligible until ${OVERNIGHT_CUTOFF_ET} ET`;
  } else {
    ageMin = (now - firstSeen) / MIN;
    freshOk = ageMin <= MAX_EVENT_AGE_MIN;
    freshDetail = `intraday age ${ageMin.toFixed(1)} min <= ${MAX_EVENT_AGE_MIN}`;
  }

  // --- gates (STRATEGY §3 hard gates + §2 eligibility) ---
  gate(
    "relevant_symbol_match",
    a.relevant === true && (a.symbol ?? "").toUpperCase() === symbol,
    `relevant=${a.relevant} llmSymbol=${a.symbol} candidate=${symbol}`,
  );
  const cat = a.category;
  gate(
    "event_type_allowed",
    cat !== null && pol.allowed_event_types.includes(cat) && !EXCLUDED_EVENT_TYPES.includes(cat),
    `category=${cat} excluded=${EXCLUDED_EVENT_TYPES.join(",")}`,
  );
  gate(
    "source_allowed",
    pol.allowed_sources === null || pol.allowed_sources.includes(inp.sourceKey),
    `sourceKey=${inp.sourceKey} allowed=${pol.allowed_sources === null ? "all" : pol.allowed_sources.join(",")}`,
  );
  gate("bullish", a.direction === "bullish", `direction=${a.direction}`);
  gate("p_bullish_min", fin(a.direction_confidence) && a.direction_confidence >= MIN_P_BULLISH, `p_bullish=${a.direction_confidence} >= ${MIN_P_BULLISH}`);
  const tier = fin(a.materiality) ? magnitudeTier(a.materiality) : "low";
  gate("magnitude_min", tier !== "low", `materiality=${a.materiality} tier=${tier} (need >= med, ${MAGNITUDE_TIERS.medMin})`);
  gate("primary_subject", inp.isPrimarySubject === true, `isPrimarySubject=${inp.isPrimarySubject}`);
  gate("novelty_new", inp.novelty === "new", `novelty=${inp.novelty}`);
  gate("evidence_verified", inp.evidenceVerified === true, `evidence quote verbatim in source=${inp.evidenceVerified}`);
  gate("no_injection_signal", a.instructions_detected_in_text === false, `instructions_detected_in_text=${a.instructions_detected_in_text}`);
  gate("no_contradicting_bearish", inp.contradictingBearishWithin24h === false, `bearish event within 24h=${inp.contradictingBearishWithin24h}`);
  gate(
    "confirmation_r_ex",
    fin(m.rExPct) && m.rExPct >= R_EX_MIN_PCT && m.rExPct <= R_EX_MAX_PCT,
    `r_ex=${m.rExPct}% within [${R_EX_MIN_PCT}%, ${R_EX_MAX_PCT}%]`,
  );
  gate("freshness", freshOk, freshDetail);
  gate("liquidity_price", fin(m.price) && m.price >= pol.min_price, `price=${m.price} >= ${pol.min_price}`);
  gate("liquidity_adv", fin(m.adv20Usd) && m.adv20Usd >= pol.min_adv_usd, `adv20=${m.adv20Usd} >= ${pol.min_adv_usd}`);
  gate(
    "liquidity_spread",
    fin(m.spreadBps) && m.spreadBps >= 0 && (m.spreadBps <= MAX_SPREAD_BPS_SCORE || iexSpreadWaived(m.adv20Usd)),
    m.spreadBps !== null && m.spreadBps > MAX_SPREAD_BPS_SCORE && iexSpreadWaived(m.adv20Usd)
      ? `spread=${m.spreadBps}bps > ${MAX_SPREAD_BPS_SCORE} waived: IEX-only quote, adv20=${m.adv20Usd} >= ${IEX_SPREAD_WAIVER_ADV_USD}`
      : `spread=${m.spreadBps}bps <= ${MAX_SPREAD_BPS_SCORE}`,
  );

  // --- factors (each in [0,1]; missing data scores 0) ---
  const lookup = cat ? MATERIALITY_LOOKUP[cat] : 0;
  const materiality = clip(lookup * MAGNITUDE_MULT[tier]);
  const direction_confidence = a.direction === "bullish" && fin(a.direction_confidence) ? clip((a.direction_confidence - 0.5) / 0.5) : 0;
  const cred = clip(fin(inp.credibility) ? inp.credibility : 0, CREDIBILITY_CLAMP[0], CREDIBILITY_CLAMP[1]);
  const source_credibility = Math.min(CREDIBILITY_CAP, cred + (inp.corroborated ? CORROBORATION_BONUS : 0));
  const freshness = Number.isFinite(ageMin) && ageMin >= 0 ? clip(Math.exp(-ageMin / FRESHNESS_TAU_MIN) * (overnight ? OVERNIGHT_MULT : 1)) : 0;
  const kPrice = fin(m.rExPct) ? clip(m.rExPct / R_EX_FULL_PCT) : 0;
  const kVol = fin(m.rvol) ? clip((m.rvol - 1) / (RVOL_FULL - 1)) : 0;
  const market_confirmation = 0.5 * kPrice + 0.5 * kVol;
  const lAdv = fin(m.adv20Usd) && m.adv20Usd > 0 ? clip(Math.log10(m.adv20Usd / ADV_REF_USD)) : 0;
  const lSpr = fin(m.spreadBps) ? clip(1 - m.spreadBps / MAX_SPREAD_BPS_SCORE) : 0;
  const liquidity = 0.5 * lAdv + 0.5 * lSpr;

  const factors: ScoreFactors = {
    materiality,
    direction_confidence,
    market_confirmation,
    source_credibility,
    freshness,
    liquidity,
  };
  const score = (Object.keys(SCORE_WEIGHTS) as (keyof ScoreFactors)[]).reduce((s, k) => s + SCORE_WEIGHTS[k] * factors[k], 0);

  return {
    factors,
    score: Math.round(score * 1e6) / 1e6,
    gates,
    eligible: gates.every((g) => g.passed),
    overnight,
  };
}
