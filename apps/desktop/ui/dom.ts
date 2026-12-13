/**
 * Small DOM helpers shared by the settings window and the tray panel. They
 * build CodeLit design-system markup (the `cl-*` classes) without a framework.
 * Text is always set as text, never as HTML.
 */
import { createElement, type IconNode } from "lucide";
import type { DesktopState } from "../sidecar/protocol";
import { describeStatus } from "./format";

type Child = Node | string | null | false | undefined;

export function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Partial<Record<string, unknown>> = {},
    ...children: Child[]
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith("on") && typeof value === "function") {
            node.addEventListener(
                key.slice(2).toLowerCase(),
                value as EventListener,
            );
        } else if (key === "text") {
            node.textContent = String(value);
        } else if (key in node && key !== "list") {
            (node as unknown as Record<string, unknown>)[key] = value;
        } else {
            node.setAttribute(key, value === true ? "" : String(value));
        }
    }
    for (const child of children) {
        if (child === null || child === undefined || child === false) continue;
        node.append(child);
    }
    return node;
}

/** A Lucide icon: 2px stroke, `currentColor`, hidden from screen readers. */
export function icon(node: IconNode, size = 16): SVGElement {
    return createElement(node, {
        width: size,
        height: size,
        "stroke-width": 2,
        "aria-hidden": "true",
    });
}

type ButtonVariant =
    | "primary"
    | "secondary"
    | "outline"
    | "ghost"
    | "soft"
    | "destructive";

/** A design-system button, with an optional leading icon. */
export function button(
    label: string,
    variant: ButtonVariant,
    onClick: () => unknown,
    options: { icon?: IconNode; disabled?: boolean; size?: "sm" | "md" } = {},
): HTMLButtonElement {
    return el(
        "button",
        {
            type: "button",
            class: `cl-btn cl-btn--${options.size ?? "md"} cl-btn--${variant}`,
            disabled: options.disabled,
            onClick,
        },
        options.icon ? icon(options.icon) : null,
        label,
    );
}

/** Follows the system's light or dark theme, as the design system's `.dark`. */
export function followSystemTheme(): void {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
        document.documentElement.classList.toggle("dark", query.matches);
    apply();
    query.addEventListener("change", apply);
}

export type Tone = "success" | "warning" | "neutral" | "default";

/** The sync status as a word and a badge tone. */
export function statusBadge(state: DesktopState): { text: string; tone: Tone } {
    const { text, tone } = describeStatus(state);
    if (!state.busy && state.status.state === "syncing") {
        return { text, tone: "default" };
    }
    return {
        text,
        tone:
            tone === "ok" ? "success" : tone === "warn" ? "warning" : "neutral",
    };
}

/** Updates a `cl-badge` element in place. */
export function setBadge(badge: HTMLElement, text: string, tone: Tone): void {
    badge.className = `cl-badge cl-badge--${tone} status-badge`;
    badge.replaceChildren(
        el("span", { class: "cl-badge__dot" }),
        el("span", { class: "status-badge__text", text }),
    );
    badge.title = text;
}

/**
 * Asks for confirmation in a design-system dialog, in place of the browser's
 * own confirm(), which looks foreign in the app. Resolves true on confirm.
 */
export function confirmDialog(options: {
    title: string;
    description: string;
    confirm: string;
    destructive?: boolean;
}): Promise<boolean> {
    return new Promise((resolve) => {
        const previous = document.activeElement as HTMLElement | null;
        const close = (result: boolean) => {
            scrim.remove();
            document.removeEventListener("keydown", onKey);
            previous?.focus();
            resolve(result);
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") close(false);
        };
        const cancel = button("Cancel", "outline", () => close(false));
        const ok = button(
            options.confirm,
            options.destructive ? "destructive" : "primary",
            () => close(true),
        );
        const dialog = el(
            "div",
            {
                class: "cl-dialog",
                role: "alertdialog",
                "aria-modal": "true",
                "aria-labelledby": "dialog-title",
                "aria-describedby": "dialog-description",
            },
            el("h2", {
                id: "dialog-title",
                class: "cl-dialog__title",
                text: options.title,
            }),
            el("p", {
                id: "dialog-description",
                class: "cl-dialog__description",
                text: options.description,
            }),
            el("div", { class: "cl-dialog__footer" }, cancel, ok),
        );
        const scrim = el(
            "div",
            {
                class: "cl-dialog__scrim",
                onClick: (event: Event) => {
                    if (event.target === scrim) close(false);
                },
            },
            dialog,
        );
        document.addEventListener("keydown", onKey);
        document.body.append(scrim);
        cancel.focus();
    });
}
