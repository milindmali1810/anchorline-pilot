import type { Metadata } from "next";
import { Suspense } from "react";
import { FamilySkeleton, FamilyView, IllustrativeBanner } from "@/components/family/FamilyView";
import { AccessNeeded, DashFrame, DataBanners } from "@/components/shell/frame";
import { attempt, guard } from "@/components/shell/guard";
import { ErrorNote } from "@/components/ui/primitives";
import { familyStart } from "@/queries/calc";
import { getFamilyView } from "@/queries/family";

export const metadata: Metadata = { title: "Family view" };

export default function FamilyPage() {
  return (
    <DashFrame route="Family view" roles={["family"]}>
      <Suspense fallback={<FamilySkeleton />}>
        <Family />
      </Suspense>
    </DashFrame>
  );
}

async function Family() {
  const session = await guard("family");
  // A family session may read only its own share: the id comes from the signed cookie, never the URL.
  if (!session?.familyId) return <AccessNeeded />;
  const familyId = session.familyId;
  const r = await attempt(() => getFamilyView(familyId));
  if (r.ok && r.data) {
    return (
      <>
        <DataBanners />
        <FamilyView d={r.data} />
      </>
    );
  }
  return (
    <>
      <IllustrativeBanner start={familyStart(1 / 14)!} />
      <h1 className="pt-6 font-serif text-[24px] leading-[30px] font-semibold">Your illustrative share</h1>
      <div className="mt-4">
        {r.ok ? (
          <ErrorNote what="your family's view">This access link is not linked to a family on record. Please ask Anchorline for a new link.</ErrorNote>
        ) : (
          <ErrorNote what="your family's view" />
        )}
      </div>
    </>
  );
}
