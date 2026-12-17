import Link from "next/link";
import { notFound } from "next/navigation";
import { Shell } from "@/components/shell";
import { HUB_SECTIONS, SECTION_LABELS, type HubSection } from "@/lib/knowledge/hub";
import { knowledgeHubEnabled } from "@/server/knowledge/store";
import { examplePage } from "@/server/knowledge/sync";

export const dynamic = "force-dynamic";

const HOW: Record<HubSection, string> = {
  deals: "One table. Keep the first row's column names as they are: the app finds each value by its column's name, so columns can be in any order and extra ones are ignored.",
  audiences: "One table. The description is copied into Main TG word for word.",
  types: "One table. Audience and Deal are written by name and must match a row on those pages. Options such as the template are written as the app shows them.",
  blocks: "A two-column table: what the block is for, and its name in Braze.",
  angles: "One table. {plan} and {action} are replaced by the campaign's plan and promoted action.",
  style: "Plain writing: headings, paragraphs and lists. The whole page is kept as the style notes.",
  visuals: "Plain writing: headings, paragraphs and lists. The whole page is kept as the visual notes.",
};

/** DEMO. How a section's Confluence page should be written, shown as the page itself. */
export default async function ExamplePage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!knowledgeHubEnabled() || !(HUB_SECTIONS as readonly string[]).includes(section)) notFound();
  const key = section as HubSection;
  const page = examplePage(key);

  return (
    <Shell
      breadcrumb={
        <>
          <Link href="/knowledge#sources" className="hover:underline">
            Knowledge hub
          </Link>{" "}
          / Example page
        </>
      }
    >
      <div className="space-y-4">
        <div className="card p-4">
          <h1 className="headingSm">{SECTION_LABELS[key]}: how the Confluence page is written</h1>
          <p className="mt-1 bodySm text-tertiary">{HOW[key]}</p>
        </div>
        <article className="card overflow-x-auto p-6" aria-label="Example page">
          {/* The app's own example file, not anything a person typed into the app. */}
          <div className="confluence-page" dangerouslySetInnerHTML={{ __html: page.html }} />
        </article>
      </div>
    </Shell>
  );
}
