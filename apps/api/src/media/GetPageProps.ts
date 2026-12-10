import { AccessControl } from "@medialit/models";

export default interface GetPageProps {
    userId: string;
    appId: string;
    page?: number;
    access?: AccessControl;
    group?: string;
    recordsPerPage?: number;
    search?: string;
    kind?: "image" | "video" | "pdf" | "other";
    /** Lowercase hex SHA-256 of the main file. */
    sha256?: string;
    /** Normalized folder; matches it and below, ignoring case. */
    folder?: string;
    sort?: "newest" | "oldest" | "name" | "largest";
}
