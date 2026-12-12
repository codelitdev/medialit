import Link from "next/link";
import { ChevronRight, Folder } from "lucide-react";
import { formatFileSize } from "@/lib/media-format";
import type { FolderListing } from "./actions";

/** Where the files list is in the app's folders, and the folders in it.
 * Folders come from the API: a file uploaded to `/photos/2026` puts
 * `2026` inside `photos`. */
export default function FolderBrowser({
    appId,
    listing,
}: {
    appId: string;
    listing: FolderListing;
}) {
    const href = (folder: string) =>
        folder === "/"
            ? `/app/${appId}/files`
            : `/app/${appId}/files?${new URLSearchParams({ folder })}`;
    const names = listing.folder.split("/").filter(Boolean);
    const crumbs = [
        { name: "All files", path: "/" },
        ...names.map((name, index) => ({
            name,
            path: `/${names.slice(0, index + 1).join("/")}`,
        })),
    ];

    return (
        <div className="mb-5 flex flex-col gap-3">
            {names.length ? (
                <nav aria-label="Folder">
                    <ol className="m-0 flex list-none flex-wrap items-center gap-1 p-0 text-sm">
                        {crumbs.map((crumb, index) => {
                            const last = index === crumbs.length - 1;
                            return (
                                <li
                                    key={crumb.path}
                                    className="flex items-center gap-1"
                                >
                                    {index > 0 ? (
                                        <ChevronRight
                                            aria-hidden="true"
                                            className="size-4 text-muted-foreground"
                                        />
                                    ) : null}
                                    {last ? (
                                        <span
                                            aria-current="page"
                                            className="font-semibold text-foreground"
                                        >
                                            {crumb.name}
                                        </span>
                                    ) : (
                                        <Link
                                            href={href(crumb.path)}
                                            className="text-muted-foreground hover:text-foreground hover:underline"
                                        >
                                            {crumb.name}
                                        </Link>
                                    )}
                                </li>
                            );
                        })}
                    </ol>
                </nav>
            ) : null}
            {listing.folders.length ? (
                <ul
                    aria-label="Folders"
                    className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 p-0"
                >
                    {listing.folders.map((folder) => (
                        <li key={folder.path}>
                            <Link
                                href={href(folder.path)}
                                className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-foreground no-underline hover:bg-muted"
                            >
                                <Folder
                                    aria-hidden="true"
                                    className="size-5 shrink-0 text-primary"
                                />
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate font-medium">
                                        {folder.name}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {folder.files}{" "}
                                        {folder.files === 1 ? "file" : "files"}{" "}
                                        · {formatFileSize(folder.size)}
                                    </span>
                                </span>
                            </Link>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
