"use server";

import { cookies } from "next/headers";
import { apiBase } from "@/lib/server-api";

export interface SessionUser {
    id: string;
    email: string;
    name?: string;
}

export interface Session {
    user: SessionUser;
}

export async function auth(): Promise<Session | null> {
    const cookieStore = await cookies();
    const cookie = cookieStore.toString();
    if (!cookie.includes("session_token")) {
        return null;
    }

    const response = await fetch(`${apiBase()}/api/auth/get-session`, {
        headers: { cookie },
        cache: "no-store",
    });
    if (!response.ok) {
        return null;
    }

    const data = await response.json();
    if (!data?.user?.id || !data?.user?.email) {
        return null;
    }

    return {
        user: {
            id: data.user.id,
            email: data.user.email,
            name: data.user.name,
        },
    };
}
