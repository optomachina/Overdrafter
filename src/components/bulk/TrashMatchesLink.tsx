import { Link } from "react-router-dom";
import { trashHref } from "@/features/trash/trash-items";

/** "N matches in Trash", linking to Trash filtered by the same query. Hidden when nothing matches. */
export function TrashMatchesLink({ count, query }: Readonly<{ count: number; query: string }>) {
  if (count <= 0) return null;
  return (
    <Link
      to={trashHref(query)}
      className="font-mono text-[10px] uppercase text-paper-muted underline decoration-paper-hairline underline-offset-4 hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-red"
    >
      {count === 1 ? "1 match in Trash" : `${count} matches in Trash`}
    </Link>
  );
}
