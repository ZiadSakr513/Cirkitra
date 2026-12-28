import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { isAccountAccessConfigured } from "../../lib/auth/setup";
import { getFirebaseAdminAuth } from "../../lib/firebase/admin";
import { getFirebaseSession, getVerifiedFirebaseSession } from "../../lib/firebase/session";
import { isLocalPreviewHostHeader } from "../../lib/security/local-preview";
import { createAdminClient } from "../../lib/supabase/admin";
import { ProjectsDashboard } from "./projects-dashboard";

export const metadata: Metadata = { title: "Your projects", robots: { index: false, follow: false } };

type LocalPreviewProjectRow = { id: string; name: string; updated_at: string };

async function LocalPreviewProjects({ userId }: { userId: string }) {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("projects")
    .select("id,name,updated_at")
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false });
  const projects = (data ?? []) as LocalPreviewProjectRow[];

  return (
    <main className="projects-shell">
      <header className="projects-header">
        <Link className="auth-brand" href="/"><Image className="brand-logo" src="/cirkitra-logo.png" alt="" width={34} height={34} /><span>Cirkitra<small>Your projects</small></span></Link>
        <div className="projects-account"><span>Local Preview</span></div>
      </header>
      <section className="projects-content">
        <div className="projects-title-row"><div><span className="projects-eyebrow">LOCAL PREVIEW</span><h1>Your projects</h1><p>Read-only view of the owner account while local preview is enabled.</p></div></div>
        {projects.length ? (
          <div className="projects-grid">{projects.map((project) => (
            <article className="project-card" key={project.id}>
              <div className="project-card-art" aria-hidden="true"><span>⚡</span><i /><i /><i /></div>
              <div className="project-card-body">
                <h2 title={project.name}>{project.name}</h2>
                <p>Edited {project.updated_at.slice(0, 10)}</p>
                <div className="project-card-actions"><Link href={`/studio?project=${encodeURIComponent(project.id)}`}>Open project <span aria-hidden="true">→</span></Link></div>
              </div>
            </article>
          ))}</div>
        ) : (
          <div className="projects-empty"><span>⌁</span><h2>No circuits yet</h2><p>Create a project while signed in to see it here.</p></div>
        )}
        <Link className="projects-back" href="/">← Cirkitra home</Link>
      </section>
    </main>
  );
}

export default async function ProjectsPage() {
  if (!isAccountAccessConfigured()) redirect("/auth?setup=1");
  const verifiedUser = await getVerifiedFirebaseSession();
  const user = verifiedUser ?? await getFirebaseSession();
  if (!user) redirect("/auth?next=%2Fprojects");

  const requestHeaders = await headers();
  if (!verifiedUser && isLocalPreviewHostHeader(requestHeaders.get("host"))) {
    return <LocalPreviewProjects userId={user.uid} />;
  }

  let displayName = typeof user.name === "string" ? user.name.trim() : "";
  if (!displayName) {
    try {
      displayName = (await getFirebaseAdminAuth().getUser(user.uid)).displayName?.trim() ?? "";
    } catch {
      // The verified session remains usable if the profile lookup is temporarily unavailable.
    }
  }
  return <ProjectsDashboard userId={user.uid} email={user.email ?? ""} displayName={displayName} />;
}
