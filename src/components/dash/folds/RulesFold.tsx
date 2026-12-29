// Fold 5: the safety rules, whether they are being followed, and who can change them.
import { connection } from "next/server";
import { Fragment } from "react";
import { activePolicy } from "@/queries/common";
import { getGovernance } from "@/queries/governance";
import { getOwnerSummary } from "@/queries/owner";
import { maskEmails, ruleSentences } from "@/queries/dashboard";
import { fmtIst } from "../../format";
import { IconCheck, IconMail, IconShield } from "../icons";
import { load } from "../load";
import { Reveal } from "../motion";
import { CornerIcon, ErrorCard, InfoTip, PanelTitle, StatusBadge } from "../ui";
import { Fold } from "./Fold";

export async function RulesFold() {
  await connection();
  const [o, p, g] = await Promise.all([load(getOwnerSummary), load(activePolicy), load(getGovernance)]);
  if (!p.ok) return <ErrorCard what="the rules" />;
  const pol = p.data;
  const rules = ruleSentences(pol?.params);
  const status = o.ok ? o.data.rules : [];
  const emails = g.ok ? g.data.emails : [];
  const verified = emails.filter((e) => e.authenticated).length;
  const waiting = g.ok && pol ? g.data.policies.filter((v) => v.version > pol.version && new Date(v.effectiveAt) > new Date()).reverse() : [];
  const changes = g.ok ? g.data.policies.filter((v) => v.source === "email").length : 0;

  return (
    <Fold
      id="rules"
      who="For Mr Anand and Karthik"
      title="Safety rules, checked every minute"
      sub="Fixed code enforces these before every order. Only Mr Karthik Anand can change them, by email."
    >
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Live checks, chained by wires: each card is one rule, its state right now. */}
        <div className="flex flex-col lg:col-span-5">
          {status.map((r, i) => (
            <Fragment key={r.rule}>
              {i > 0 ? <span aria-hidden="true" className="wire wire-y mx-auto h-5" /> : null}
              <Reveal delay={i * 90} className="card px-4 pt-5 pb-4">
                <PanelTitle className="text-[11px]">{r.rule}</PanelTitle>
                <div className="mt-3 flex items-start gap-3">
                  <StatusBadge tone={r.state}>{r.state === "ok" ? "OK" : r.state === "warning" ? "Watch" : r.state === "critical" ? "Broken" : "Unknown"}</StatusBadge>
                  <p className="min-w-0 text-[14px] leading-5 text-ink-2">{r.text}</p>
                </div>
              </Reveal>
            </Fragment>
          ))}
          {status.length ? <span aria-hidden="true" className="wire wire-y mx-auto h-5" /> : null}
          <Reveal delay={status.length * 90} className="card px-4 pt-5 pb-4">
            <PanelTitle className="text-[11px]">Instruction emails</PanelTitle>
            <div className="mt-3 min-w-0 pr-12 text-[14px] leading-5">
              <p className="text-ink-2">
                {emails.length
                  ? `${emails.length} received, ${verified} from the verified sender, ${changes} rule change${changes === 1 ? "" : "s"} made. Others are logged and ignored.`
                  : "None yet. A verified email from Mr Karthik Anand is the only way to change a rule."}
              </p>
              {emails[0] ? (
                <p className="mt-1 truncate text-[12px] text-ink-3">
                  Latest: {fmtIst(emails[0].receivedAt)} · {emails[0].authenticated ? (emails[0].subject ?? "(no subject)") : `from ${maskEmails(emails[0].from)}, ignored`}
                </p>
              ) : null}
            </div>
            <CornerIcon>
              <IconMail size={18} />
            </CornerIcon>
          </Reveal>
        </div>

        <Reveal delay={120} className="card self-start p-5 pt-6 pb-16 lg:col-span-7">
          <PanelTitle>Rules in force</PanelTitle>
          {pol ? <p className="mt-1 text-center text-[12px] text-ink-3">Version {pol.version} · since {fmtIst(pol.effectiveAt)}</p> : null}
          {waiting.map((v) => (
            <p key={v.version} className="mt-1 text-center text-[12px] text-ink-3">
              Version {v.version} starts {fmtIst(v.effectiveAt)}
            </p>
          ))}
          <ul className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {rules.map((r) => (
              <li key={r.key} className="flex items-start gap-2.5 rounded-[10px] py-2">
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-gain-soft text-gain-ink shadow-[inset_0_0_0_1px_rgba(74,222,128,0.4)]">
                  <IconCheck size={12} />
                </span>
                <span className="text-[14px] leading-5 font-medium">
                  {r.title} <InfoTip text={r.text} />
                </span>
              </li>
            ))}
          </ul>
          <CornerIcon>
            <IconShield size={18} />
          </CornerIcon>
        </Reveal>
      </div>
    </Fold>
  );
}
