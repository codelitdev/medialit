"use server";

import { serverApi } from "@/lib/server-api";

/** A file in the trash (issue #320). */
export type TrashItem = {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    access: "public" | "private";
    kind: "image" | "video" | "pdf" | "other";
    group?: string;
    uniquePath: boolean;
    trashedAt: string;
    deleteAt: string;
};

export type TrashPage = { items: TrashItem[]; total: number; size: number };

export async function getTrash(
    appId: string,
    page: number,
    limit: number,
): Promise<TrashPage> {
    const query = new URLSearchParams({
        page: String(page || 1),
        limit: String(limit),
    });
    const response = await serverApi(
        `/api/apps/${encodeURIComponent(appId)}/trash?${query.toString()}`,
    );
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Failed to list the trash");
    }
    return response.json();
}
