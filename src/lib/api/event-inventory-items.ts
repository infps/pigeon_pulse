import { useApiQuery } from "@/hooks/useApi";
import { useApiMutation } from "@/hooks/useApiMutation";
import { apiEndpoints } from "@/lib/endpoints";

export interface EventInventoryItemsFilters {
  paymentStatus?: string;
  arrivalFrom?: string;
  arrivalTo?: string;
  /** List soft-deleted entries instead of live ones. */
  deleted?: boolean;
}

export const useListEventInventoryItems = (
  eventId: number | string,
  endpoint?: string,
  filters?: EventInventoryItemsFilters,
  seasonId?: number | null
) => {
  const params: Record<string, string> = {};
  if (filters?.paymentStatus && filters.paymentStatus !== "all") params.paymentStatus = filters.paymentStatus;
  if (filters?.arrivalFrom) params.arrivalFrom = filters.arrivalFrom;
  if (filters?.arrivalTo) params.arrivalTo = filters.arrivalTo;
  if (filters?.deleted) params.deleted = "1";
  if (seasonId) params.seasonId = String(seasonId);
  const queryKey = [
    "event-inventory-items",
    "list",
    String(eventId),
    params.paymentStatus ?? "",
    params.arrivalFrom ?? "",
    params.arrivalTo ?? "",
    String(seasonId ?? ""),
    params.deleted ?? "",
  ];
  return useApiQuery({
    queryKey,
    endpoint: endpoint || apiEndpoints.eventInventory.itemsByEvent(eventId),
    enabled: !!eventId,
    params: Object.keys(params).length > 0 ? params : undefined,
  });
};

// seasonId: without it the route falls back to the event's active season,
// so birds land in a season other than the one the admin is viewing.
export function useAddBirdsToEvent(eventId: string | number, seasonId?: number | null) {
  return useApiMutation({
    method: "POST",
    endpoint: apiEndpoints.eventInventory.addBirds(eventId),
    params: seasonId ? { seasonId: String(seasonId) } : undefined,
    queryKey: ["event-inventory-items"],
    exact: false,
  });
}

export function useRegisterBirdToEvent(eventId: string | number, seasonId?: number | null) {
  return useApiMutation({
    method: "POST",
    endpoint: `/api/admin/event/${eventId}/register-bird`,
    params: seasonId ? { seasonId: String(seasonId) } : undefined,
    queryKey: ["event-inventory-items"],
    exact: false,
  });
}

export const useListEventInventoryItemsBySeason = (seasonId: number | string | null) => {
  const params: Record<string, string> = seasonId ? { seasonId: String(seasonId) } : {};
  return useApiQuery({
    queryKey: ["event-inventory-items", "by-season", String(seasonId ?? "")],
    // ponytail: route ignores eventId when seasonId provided; 0 is valid (not NaN)
    endpoint: apiEndpoints.eventInventory.itemsByEvent(0),
    enabled: !!seasonId,
    params: Object.keys(params).length > 0 ? params : undefined,
  });
};

/** Soft-delete a bird's event entry (POST) or restore it (DELETE). */
export async function setEntryDeleted(itemId: number, deleted: boolean): Promise<string> {
  const res = await fetch(`/api/admin/event-inventory-item/${itemId}/delete`, {
    method: deleted ? "POST" : "DELETE",
    credentials: "include",
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.message || "Request failed");
  return json?.message ?? "";
}
