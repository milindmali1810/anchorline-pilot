import { Shell } from "@/components/dash/Shell";

export default function DashLayout({ children }: LayoutProps<"/">) {
  return <Shell>{children}</Shell>;
}
