import Link from "next/link";
import { Stage } from "@/components/stage";
import { Bento, Flow, Footer, Numbers, Principle, Run } from "@/components/sections";
import { APP, REPO } from "@/lib/paper";

export default function Home() {
  return (
    <main>
      <nav className="nav">
        <Link href="/" className="brand">Meridian</Link>
        <div>
          <a href="#how">How it works</a>
          <a href="#inside">Inside</a>
          <Link href="/paper">White paper</Link>
          <a href="#run">Run it</a>
          {APP && <a href={APP}>Recorded run</a>}
          <a href={REPO} target="_blank" rel="noreferrer" className="cta">GitHub</a>
        </div>
      </nav>
      <Stage />
      <Numbers />
      <Flow />
      <Bento />
      <Principle />
      <Run />
      <Footer />
    </main>
  );
}
