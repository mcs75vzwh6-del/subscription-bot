import Fuse from "fuse.js";
import { getAllServiceLinks } from "./db.js";

export type MatchResult = {
  display_name: string;
  cancel_url: string;
  slug: string;
} | null;

export function matchService(serviceName: string): MatchResult {
  const links = getAllServiceLinks();
  if (links.length === 0) return null;

  const items = links.flatMap((link) => {
    const aliases = JSON.parse(link.aliases) as string[];
    return [
      { name: link.display_name, slug: link.slug, cancel_url: link.cancel_url },
      ...aliases.map((a) => ({
        name: a,
        slug: link.slug,
        cancel_url: link.cancel_url,
      })),
    ];
  });

  const fuse = new Fuse(items, {
    keys: ["name"],
    threshold: 0.4,
    ignoreLocation: true,
  });

  const results = fuse.search(serviceName.trim());
  if (results.length === 0) return null;

  const best = results[0].item;
  const canonical = links.find((l) => l.slug === best.slug)!;
  return {
    slug: canonical.slug,
    display_name: canonical.display_name,
    cancel_url: canonical.cancel_url,
  };
}
