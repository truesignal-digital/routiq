import type { MemberListItem, MemberStatus, Role } from "@routiq/contracts";

export interface MemberListResponse {
  items: MemberListItem[];
  nextCursor: string | null;
}

export interface MemberListParams {
  /** Off by default server-side; the screen turns it on to reactivate someone. */
  includeDeactivated?: boolean;
  /** Asking for DEACTIVATED needs no `includeDeactivated`. */
  status?: MemberStatus;
  role?: Role;
  /** Members who can work in this branch, those with every branch included. */
  branchId?: string;
  /** Matches the name or the username. */
  search?: string;
  /** `field:asc|desc` over the read's declared sortFields; the cursor keys on it. */
  sort?: string;
  cursor?: string;
  limit?: number;
}

function memberQuery(params: MemberListParams): string {
  const query = new URLSearchParams();
  if (params.includeDeactivated) query.append("includeDeactivated", "true");
  if (params.status) query.append("status", params.status);
  if (params.role) query.append("role", params.role);
  if (params.branchId) query.append("branchId", params.branchId);
  if (params.search) query.append("search", params.search);
  if (params.sort) query.append("sort", params.sort);
  if (params.cursor) query.append("cursor", params.cursor);
  if (params.limit !== undefined) query.append("limit", String(params.limit));
  const search = query.toString();
  return search === "" ? "" : `?${search}`;
}

export async function fetchMembers(
  token: string,
  params: MemberListParams = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<MemberListResponse> {
  const response = await fetchImpl(`/v1/members${memberQuery(params)}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`MEMBERS_${response.status}`);
  return (await response.json()) as MemberListResponse;
}
