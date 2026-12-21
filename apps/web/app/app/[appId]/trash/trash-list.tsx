"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { formatFileSize, formatRelativeUpload } from "@/lib/media-format";
import { FileTypeIcon } from "../files/file-preview";
import type { TrashItem } from "./actions";

type Confirm = { kind: "one"; item: TrashItem } | { kind: "all" } | null;

function displayName(item: TrashItem): string {
    if (!item.uniquePath) return item.originalFileName;
    const group = item.group && item.group !== "/" ? item.group : "";
    return `${group}/${item.originalFileName}`;
}

function formatDay(value: string): string {
    return new Date(value).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
    });
}

export default function TrashList({
    appId,
    items,
    total,
}: {
    appId: string;
    items: TrashItem[];
    total: number;
}) {
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<Confirm>(null);
    const base = `/api/apps/${encodeURIComponent(appId)}/trash`;

    async function call(
        key: string,
        url: string,
        method: "POST" | "DELETE",
        fallback: string,
    ) {
        setBusy(key);
        try {
            const response = await fetch(url, { method });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || fallback);
            return data;
        } catch (error) {
            toast.error("Uh oh!", {
                description: error instanceof Error ? error.message : fallback,
            });
            return null;
        } finally {
            setBusy(null);
        }
    }

    async function restore(item: TrashItem) {
        const done = await call(
            item.mediaId,
            `${base}/${encodeURIComponent(item.mediaId)}/restore`,
            "POST",
            "Could not restore the file",
        );
        if (!done) return;
        toast.success("Restored", {
            description: `${item.originalFileName} is back in Files`,
        });
        router.refresh();
    }

    async function deleteConfirmed() {
        if (!confirm) return;
        if (confirm.kind === "one") {
            const { item } = confirm;
            const done = await call(
                item.mediaId,
                `${base}/${encodeURIComponent(item.mediaId)}`,
                "DELETE",
                "Could not delete the file",
            );
            if (!done) return;
            toast.success("Permanently deleted", {
                description: item.originalFileName,
            });
        } else {
            const done = await call(
                "all",
                base,
                "DELETE",
                "Could not empty the trash",
            );
            if (!done) return;
            if (done.failed) {
                toast.error("Some files could not be deleted", {
                    description: `${done.deleted} deleted, ${done.failed} failed`,
                });
            } else {
                toast.success("Trash emptied", {
                    description: `${done.deleted} ${done.deleted === 1 ? "file" : "files"} permanently deleted`,
                });
            }
        }
        setConfirm(null);
        router.refresh();
    }

    if (items.length === 0) {
        return (
            <div className="file-empty-filter" role="status">
                The trash is empty.
            </div>
        );
    }

    return (
        <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
                <span>Restore a file to bring it back with the same URL.</span>
                <Button
                    variant="destructive"
                    onClick={() => setConfirm({ kind: "all" })}
                    disabled={busy !== null}
                >
                    <Trash2 aria-hidden="true" />
                    Empty trash
                </Button>
            </div>

            <div className="file-table-box">
                <table className="file-table">
                    <thead>
                        <tr>
                            <th>Name</th>
                            <th>Size</th>
                            <th>Deleted</th>
                            <th>Deletes on</th>
                            <th>
                                <span className="visually-hidden">Actions</span>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {items.map((item) => (
                            <tr key={item.mediaId}>
                                <td>
                                    <span className="file-table-name">
                                        <span
                                            className="file-table-tile"
                                            data-kind={
                                                item.kind === "other"
                                                    ? "file"
                                                    : item.kind
                                            }
                                        >
                                            <FileTypeIcon
                                                mimeType={item.mimeType}
                                            />
                                        </span>
                                        <span className="ell">
                                            {displayName(item)}
                                        </span>
                                    </span>
                                </td>
                                <td className="file-table-size">
                                    {formatFileSize(item.size)}
                                </td>
                                <td className="muted">
                                    {formatRelativeUpload(item.trashedAt)}
                                </td>
                                <td className="muted">
                                    {formatDay(item.deleteAt)}
                                </td>
                                <td>
                                    <div className="flex justify-end gap-1.5">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            aria-label={`Restore ${displayName(item)}`}
                                            onClick={() => restore(item)}
                                            disabled={busy !== null}
                                        >
                                            <RotateCcw aria-hidden="true" />
                                            {busy === item.mediaId
                                                ? "Working…"
                                                : "Restore"}
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            aria-label={`Permanently delete ${displayName(item)}`}
                                            onClick={() =>
                                                setConfirm({
                                                    kind: "one",
                                                    item,
                                                })
                                            }
                                            disabled={busy !== null}
                                        >
                                            Permanently delete
                                        </Button>
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            <Dialog
                open={confirm !== null}
                onOpenChange={(open) => {
                    if (!open && busy === null) setConfirm(null);
                }}
            >
                <DialogContent className="sm:max-w-[420px]">
                    <DialogHeader>
                        <DialogTitle>
                            {confirm?.kind === "one"
                                ? `Permanently delete ${confirm.item.originalFileName}?`
                                : `Permanently delete ${total} ${total === 1 ? "file" : "files"}?`}
                        </DialogTitle>
                        <DialogDescription>
                            This removes{" "}
                            {confirm?.kind === "one"
                                ? "the file"
                                : "everything in the trash"}{" "}
                            from storage. This can’t be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setConfirm(null)}
                            disabled={busy !== null}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={deleteConfirmed}
                            disabled={busy !== null}
                        >
                            {busy !== null ? "Deleting…" : "Permanently delete"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
