import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { auth } from "@/auth";
import { formatAppStorage } from "@/lib/media-format";
import { getTrash, type TrashPage } from "./actions";
import TrashList from "./trash-list";

const filesPerPage = 20;

export default async function Trash(props: {
    params: Promise<{ appId: string }>;
    searchParams: Promise<{ page?: string }>;
}) {
    const [{ appId }, searchParams, session] = await Promise.all([
        props.params,
        props.searchParams,
        auth(),
    ]);
    if (!session) redirect("/login");

    const requested = Number.parseInt(searchParams.page ?? "1", 10);
    let page = Number.isFinite(requested) && requested > 0 ? requested : 1;
    let trash: TrashPage;
    try {
        trash = await getTrash(appId, page, filesPerPage);
        const totalPages = Math.max(1, Math.ceil(trash.total / filesPerPage));
        if (page > totalPages) {
            page = totalPages;
            trash = await getTrash(appId, page, filesPerPage);
        }
    } catch (error) {
        return (
            <div className="inline-error" role="alert">
                {error instanceof Error
                    ? error.message
                    : "Could not load the trash"}
            </div>
        );
    }

    const totalPages = Math.max(1, Math.ceil(trash.total / filesPerPage));
    const pageHref = (next: number) => `/app/${appId}/trash?page=${next}`;

    return (
        <>
            <div className="workspace-page-heading">
                <div>
                    <h1>Trash</h1>
                    <p>
                        {trash.total === 0
                            ? "Deleted files stay here for 30 days, then they are permanently deleted."
                            : `${trash.total} ${trash.total === 1 ? "file" : "files"} · ${formatAppStorage(trash.size)}, counted toward storage · permanently deleted after 30 days`}
                    </p>
                </div>
            </div>

            <TrashList appId={appId} items={trash.items} total={trash.total} />

            {trash.total > filesPerPage ? (
                <div className="file-pagination">
                    <span>
                        Page {page} of {totalPages}
                    </span>
                    <div className="file-pagination-actions">
                        <Link
                            className="pager-button"
                            href={pageHref(Math.max(1, page - 1))}
                            aria-disabled={page <= 1}
                        >
                            <ArrowLeft aria-hidden="true" />
                            Previous
                        </Link>
                        <Link
                            className="pager-button"
                            href={pageHref(Math.min(totalPages, page + 1))}
                            aria-disabled={page >= totalPages}
                        >
                            Next
                            <ArrowRight aria-hidden="true" />
                        </Link>
                    </div>
                </div>
            ) : null}
        </>
    );
}
