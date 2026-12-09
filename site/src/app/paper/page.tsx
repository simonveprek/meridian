import type { Metadata } from "next";
import Link from "next/link";
import { Paper } from "@/components/paper";

export const metadata: Metadata = {
  title: "White paper",
  description: "How Meridian turns a described event into ninety simulated days of world trade.",
};

export default function Page() {
  return (
    <main className="pb-24">
      <nav className="nav">
        <Link href="/" className="brand">Meridian</Link>
        <div>
          <Link href="/">Back to the globe</Link>
        </div>
      </nav>
      <div className="wrap pt-[clamp(110px,16vh,170px)]">
        <Paper />
      </div>
    </main>
  );
}
