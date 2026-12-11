// Unknown trade links get a real 404 (owner: Frontend). The trade page streams, which fixes its status at 200
// before the lookup finishes, so the existence check runs here, before rendering starts.
// Fails open: if the check itself errors, the page renders and shows its own "not found" message.
import { NextResponse, type NextRequest } from "next/server";
import { q } from "@/lib/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const config = { matcher: "/karthik/trades/:id" };

export async function proxy(request: NextRequest) {
  const id = request.nextUrl.pathname.split("/").pop() ?? "";
  let known = false;
  if (UUID.test(id)) {
    try {
      const [r] = await q<{ ok: boolean }>(
        `select exists(select 1 from positions where id = $1) or exists(select 1 from candidates where id = $1) as ok`,
        [id],
      );
      known = Boolean(r?.ok);
    } catch {
      return NextResponse.next();
    }
  }
  if (known) return NextResponse.next();
  // Rewrite to a path no route matches, so the app's not-found page renders with a 404 status.
  return NextResponse.rewrite(new URL("/_trade-not-found", request.url), { status: 404 });
}
