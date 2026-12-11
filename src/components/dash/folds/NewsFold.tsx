// Fold 4: how news becomes a trade. Doubles as the "how it works" explainer.
import { connection } from "next/server";
import { Fragment } from "react";
import { getIntelligence, type EventVM } from "@/queries/intelligence";
import { fmtIst, fmtNum } from "../../format";
import { Spark } from "../charts";
import { IconBrain, IconExternal, IconNews, IconScale, IconTarget } from "../icons";
import { load, num } from "../load";
import { CountUp, GrowBar, Reveal, ShowMore } from "../motion";
import { CornerIcon, ErrorCard, InfoTip, PanelTitle, Pill } from "../ui";
import { Fold } from "./Fold";

const OUT: Record<EventVM["outcome"], { label: string; tone: "gain" | "warn" | "brand" | "neutral" }> = {
  traded: { label: "Traded", tone: "gain" },
  rejected: { label: "Skipped", tone: "warn" },
  assessed: { label: "Read by AI", tone: "brand" },
  "not assessed": { label: "Not assessed", tone: "neutral" },
};

export async function NewsFold() {
  await connection();
  const r = await load(getIntelligence);
  if (!r.ok) return <ErrorCard what="the news" />;
  const v = r.data;
  const t = v.totals;
  const steps = [
    { label: "News read", value: t.events, icon: <IconNews size={18} />, bar: "bg-brand", tip: "Company filings (SEC), press-release wires and market news, collected every minute." },
    { label: "Judged by AI", value: t.assessed, icon: <IconBrain size={18} />, bar: "bg-brand", tip: "News about a tradeable stock is read by an AI model, which must quote its evidence word for word." },
    { label: "Skipped by rules", value: t.rejected, icon: <IconScale size={18} />, bar: "bg-warning", tip: "Fixed code scores each reading and checks every safety rule. Weak or unverified signals are skipped. The AI can never place a trade." },
    { label: "Became a trade", value: t.traded, icon: <IconTarget size={18} />, bar: "bg-gain", tip: "Passed every check: a buy order is sent with a protective stop, and the stock is sold within 3 trading days." },
  ];
  const max = Math.max(1, ...steps.map((s) => s.value));
  const sources = [...v.sources].sort((a, b) => num(b.credibility) - num(a.credibility)).slice(0, 6);

  return (
    <Fold id="news" who="How it works" title="From news to trade" sub="Most news is ignored on purpose. Only strong, verified signals become trades.">
      {/* The pipeline: four readings joined by wires, a pulse of light running along each. */}
      <ol className="flex flex-col items-stretch lg:flex-row">
        {steps.map((s, i) => (
          <Fragment key={s.label}>
            {i > 0 ? <li aria-hidden="true" className="wire wire-y mx-auto h-6 lg:hidden" /> : null}
            {i > 0 ? <li aria-hidden="true" className="wire wire-x hidden w-8 shrink-0 self-center lg:block" /> : null}
            <Reveal as="li" delay={i * 110} className="card min-w-0 flex-1 px-4 pt-5 pb-4">
              <PanelTitle className="text-[11px]">
                {s.label}
                <InfoTip text={s.tip} />
              </PanelTitle>
              <p className="tnum mt-3 text-[30px] leading-9 font-semibold">
                <CountUp to={s.value} final={fmtNum(s.value, 0)} />
              </p>
              <div className="mt-2 mr-14 h-1 rounded-full bg-white/10">
                <GrowBar pct={Math.max(2, (s.value / max) * 100)} className={s.bar} delay={200 + i * 110} />
              </div>
              <CornerIcon>{s.icon}</CornerIcon>
            </Reveal>
          </Fragment>
        ))}
      </ol>

      <div className="mt-5 grid gap-5 lg:grid-cols-12">
        <Reveal delay={150} className="card pt-6 lg:col-span-7">
          <div className="px-5 pb-2">
            <PanelTitle>Latest news read</PanelTitle>
          </div>
          <ul className="divide-y divide-white/[0.06]">
            <ShowMore
              limit={5}
              label="Show more news"
              items={v.events.map((e) => (
                <li key={e.id} className="flex items-start gap-3 px-5 py-2.5">
                  <div className="min-w-0 flex-1">
                    <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-start gap-1 text-[14px] leading-5 font-semibold text-ink hover:text-brand">
                      <span className="line-clamp-1">{e.headline}</span>
                      <IconExternal size={12} className="mt-1 shrink-0 text-ink-3" />
                    </a>
                    <p className="text-[12px] text-ink-2">
                      {e.source} · {fmtIst(e.publishedAt)}
                      {e.symbols.length ? ` · ${e.symbols.slice(0, 3).join(", ")}` : ""}
                    </p>
                  </div>
                  <Pill tone={OUT[e.outcome].tone}>{OUT[e.outcome].label}</Pill>
                </li>
              ))}
            />
          </ul>
        </Reveal>

        <Reveal delay={250} className="card p-5 pt-6 lg:col-span-5">
          <PanelTitle>
            Source trust <InfoTip text="0 means never trust, 1 means always trust. The score moves after every finished trade, so sources whose news leads to losses lose influence." />
          </PanelTitle>
          <ul className="mt-3 space-y-3">
            {sources.map((s, i) => (
              <li key={s.id}>
                <div className="flex items-center gap-3">
                  <p className="min-w-0 flex-1 truncate text-[14px] font-medium">{s.name}</p>
                  {s.history.length > 1 ? <Spark values={s.history.map((h) => num(h.score))} width={72} height={22} /> : null}
                  <span className="tnum w-10 text-right font-semibold">{fmtNum(s.credibility, 2)}</span>
                </div>
                <div className="mt-1 h-1 rounded-full bg-white/10">
                  <GrowBar pct={num(s.credibility) * 100} className="bg-brand" delay={300 + i * 80} />
                </div>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </Fold>
  );
}
