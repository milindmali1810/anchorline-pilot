import Link from "next/link";

export default function NotFound() {
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-xl px-3 py-16 sm:px-4">
      <p className="font-serif text-[20px] leading-6 font-semibold">Anchorline</p>
      <h1 className="mt-6 font-serif text-[24px] leading-[30px] font-semibold">This page does not exist</h1>
      <p className="mt-3 text-ink-2">
        The address may be mistyped. If you were given an access link, open it again exactly as it was sent to you.
      </p>
      <p className="mt-6">
        <Link href="/">About the pilot</Link>
      </p>
    </main>
  );
}
