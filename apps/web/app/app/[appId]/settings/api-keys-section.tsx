"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { ApiKey, ApiKeyAccess } from "@medialit/models";
import { createApiKey, revokeApiKey } from "@/app/actions";
import ApiKeyReveal from "@/components/api-key-reveal";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";

/* A fixed locale and time zone, so the server and the browser render the
   same text and hydration doesn't mismatch. */
const dateFormat = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
});

const ACCESS_OPTIONS: {
    value: ApiKeyAccess;
    label: string;
    hint: string;
}[] = [
    {
        value: "read_write",
        label: "Read and write",
        hint: "Upload, change and delete files, and manage webhooks and settings.",
    },
    {
        value: "read",
        label: "Read only",
        hint: "List and fetch files, webhooks and settings. Can’t upload or change anything.",
    },
];

const ACCESS_LABELS: Record<ApiKeyAccess, string> = {
    read_write: "Read and write",
    read: "Read only",
};

function formatDate(value: string | null): string {
    if (!value) return "Never";
    return dateFormat.format(new Date(value));
}

export default function ApiKeysSection({
    appId,
    keys,
    limit,
}: {
    appId: string;
    keys: ApiKey[];
    limit: number;
}) {
    const router = useRouter();
    const [createOpen, setCreateOpen] = useState(false);
    const [revoking, setRevoking] = useState<ApiKey | null>(null);
    const atLimit = keys.length >= limit;

    return (
        <div className="grid gap-4">
            {keys.length === 0 ? (
                <p className="m-0 text-[11px] leading-normal text-muted-foreground">
                    This app has no API keys yet. Create one to use the SDK or
                    REST API.
                </p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                        <thead>
                            <tr className="text-[11px] text-muted-foreground">
                                <th className="py-2 pr-4 font-medium">Name</th>
                                <th className="py-2 pr-4 font-medium">Key</th>
                                <th className="py-2 pr-4 font-medium">
                                    Access
                                </th>
                                <th className="py-2 pr-4 font-medium">
                                    Created
                                </th>
                                <th className="py-2 pr-4 font-medium">
                                    Last used
                                </th>
                                <th className="py-2">
                                    <span className="sr-only">Actions</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {keys.map((key) => (
                                <tr key={key.keyId} className="border-t">
                                    <td className="py-2 pr-4">{key.name}</td>
                                    <td className="py-2 pr-4 font-mono">
                                        {key.keyPrefix}…
                                    </td>
                                    <td className="py-2 pr-4 whitespace-nowrap">
                                        {ACCESS_LABELS[key.access] ??
                                            ACCESS_LABELS.read_write}
                                    </td>
                                    <td className="py-2 pr-4">
                                        {formatDate(key.createdAt)}
                                    </td>
                                    <td className="py-2 pr-4">
                                        {formatDate(key.lastUsedAt)}
                                    </td>
                                    <td className="py-2 text-right">
                                        {key.managedByConfiguration ? (
                                            <span
                                                className="text-[11px] text-muted-foreground"
                                                title="Set by MEDIALIT_BOOTSTRAP_API_KEY. Change or remove that setting to rotate it."
                                            >
                                                Managed by configuration
                                            </span>
                                        ) : (
                                            <button
                                                type="button"
                                                className="workspace-button ghost"
                                                aria-label={`Revoke ${key.name}`}
                                                onClick={() => setRevoking(key)}
                                            >
                                                Revoke
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
                <button
                    type="button"
                    className="workspace-button"
                    disabled={atLimit}
                    onClick={() => setCreateOpen(true)}
                >
                    Create key
                </button>
                {atLimit ? (
                    <span className="text-[11px] text-muted-foreground">
                        Apps can have {limit} keys. Revoke one you no longer use
                        to create another.
                    </span>
                ) : null}
            </div>

            <CreateKeyDialog
                appId={appId}
                open={createOpen}
                onOpenChange={(open) => {
                    setCreateOpen(open);
                    if (!open) router.refresh();
                }}
            />
            <RevokeKeyDialog
                appId={appId}
                apiKey={revoking}
                onClose={(revoked) => {
                    setRevoking(null);
                    if (revoked) router.refresh();
                }}
            />
        </div>
    );
}

function CreateKeyDialog({
    appId,
    open,
    onOpenChange,
}: {
    appId: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [name, setName] = useState("");
    const [access, setAccess] = useState<ApiKeyAccess>("read_write");
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const [secret, setSecret] = useState<string | null>(null);

    function handleOpenChange(next: boolean) {
        if (!next) {
            // The secret must not linger once the dialog closes.
            setName("");
            setAccess("read_write");
            setError("");
            setSecret(null);
        }
        onOpenChange(next);
    }

    async function submit(event: FormEvent) {
        event.preventDefault();
        setPending(true);
        setError("");
        const result = await createApiKey(appId, name.trim(), access);
        setPending(false);
        if (!result.success) {
            setError(result.error);
            return;
        }
        setSecret(result.key);
    }

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent className="sm:max-w-[480px]">
                <DialogHeader>
                    <DialogTitle>
                        {secret ? "Store your new key" : "Create API key"}
                    </DialogTitle>
                    <DialogDescription>
                        {secret
                            ? "Use it in the x-medialit-apikey header. Keep it out of client-side code."
                            : "Name the key after where you’ll use it, so you know which one to revoke later."}
                    </DialogDescription>
                </DialogHeader>
                {secret ? (
                    <>
                        <ApiKeyReveal secret={secret} />
                        <DialogFooter>
                            <button
                                type="button"
                                className="workspace-button"
                                onClick={() => handleOpenChange(false)}
                            >
                                Done
                            </button>
                        </DialogFooter>
                    </>
                ) : (
                    <form onSubmit={submit} className="grid gap-4">
                        <div className="settings-field">
                            <label htmlFor="api-key-name">Name</label>
                            <input
                                id="api-key-name"
                                className="settings-input"
                                value={name}
                                maxLength={100}
                                required
                                placeholder="Production server"
                                onChange={(event) =>
                                    setName(event.target.value)
                                }
                            />
                        </div>
                        <fieldset className="m-0 grid gap-2 border-0 p-0">
                            <legend className="mb-2 p-0 text-xs font-semibold leading-4">
                                Access
                            </legend>
                            {ACCESS_OPTIONS.map((option) => (
                                <label
                                    key={option.value}
                                    className="flex cursor-pointer items-start gap-2"
                                >
                                    <input
                                        type="radio"
                                        name="api-key-access"
                                        value={option.value}
                                        checked={access === option.value}
                                        onChange={() => setAccess(option.value)}
                                        className="mt-1 accent-[color:var(--foreground)]"
                                    />
                                    <span className="grid gap-0.5">
                                        <span className="text-[13px] leading-5">
                                            {option.label}
                                        </span>
                                        <span className="text-[11px] leading-normal text-muted-foreground">
                                            {option.hint}
                                        </span>
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                        {error ? (
                            <p className="inline-error" role="alert">
                                {error}
                            </p>
                        ) : null}
                        <DialogFooter>
                            <button
                                type="button"
                                className="workspace-button secondary"
                                disabled={pending}
                                onClick={() => handleOpenChange(false)}
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="workspace-button"
                                disabled={pending || !name.trim()}
                            >
                                {pending ? "Creating…" : "Create key"}
                            </button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

function RevokeKeyDialog({
    appId,
    apiKey,
    onClose,
}: {
    appId: string;
    apiKey: ApiKey | null;
    onClose: (revoked: boolean) => void;
}) {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");

    async function revoke() {
        if (!apiKey) return;
        setPending(true);
        setError("");
        const result = await revokeApiKey(appId, apiKey.keyId);
        setPending(false);
        if (!result.success) {
            setError(result.error || "Could not revoke the key.");
            return;
        }
        onClose(true);
    }

    return (
        <Dialog
            open={apiKey !== null}
            onOpenChange={(open) => {
                if (!open) {
                    setError("");
                    onClose(false);
                }
            }}
        >
            <DialogContent className="sm:max-w-[440px]">
                <DialogHeader>
                    <DialogTitle>Revoke {apiKey?.name}?</DialogTitle>
                    <DialogDescription>
                        Anything using {apiKey?.keyPrefix}… stops working right
                        away, along with upload signatures it created. This
                        can’t be undone.
                    </DialogDescription>
                </DialogHeader>
                {error ? (
                    <p className="inline-error" role="alert">
                        {error}
                    </p>
                ) : null}
                <DialogFooter>
                    <button
                        type="button"
                        className="workspace-button secondary"
                        disabled={pending}
                        onClick={() => onClose(false)}
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="workspace-button danger"
                        disabled={pending}
                        onClick={revoke}
                    >
                        {pending ? "Revoking…" : "Revoke key"}
                    </button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
