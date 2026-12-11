import { DeskNav } from "@/components/dash/client";

export default function DeskLayout({ children }: LayoutProps<"/karthik">) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[24px] leading-8 font-semibold">Trading desk</h1>
        <p className="text-[14px] text-ink-2">The full picture for Mr Karthik Anand: every trade and its reason, the news behind it, the rules and the daily running cost.</p>
      </div>
      <DeskNav />
      {children}
    </div>
  );
}
