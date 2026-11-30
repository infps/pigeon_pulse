"use client";

import { shortBand } from "@/lib/bird-constants";
import type { Event, EventInventoryItem, FeeScheme } from "@/lib/types";
import { useState, useMemo, useRef, useCallback, useEffect, useReducer } from "react";
import { useWebSerial } from "@/hooks/useWebSerial";
import { ScannerButtons } from "@/components/scanner-buttons";
import {
  AddBirdForm,
  createAddBirdFormState,
  buildAddBirdPayload,
  validateAddBirdForm,
} from "@/components/add-bird-form";
import type { AddBirdFormState } from "@/components/add-bird-form";
import { useListEventInventoryItems, useAddBirdsToEvent, useRegisterBirdToEvent, useListEventInventoryItemsBySeason, setEntryDeleted } from "@/lib/api/event-inventory-items";
import { useSeasonContext } from "@/lib/season-context";
import { useListEvents } from "@/lib/api/events";
import { Input } from "@/components/ui/input";
import { useApiQuery } from "@/hooks/useApi";
import { DataTable } from "@/components/ui/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Plus, WifiOff, Usb, Upload, Download } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { createBirdsColumns, birdHasLostHistory } from "./birds-columns";
import { Switch } from "@/components/ui/switch";
import { SubstitutionDialog } from "./substitution-dialog";
import { EditBirdDialog } from "@/components/edit-bird-dialog";
import { BirdDetailDialog } from "@/components/bird-detail-dialog";
import { ImportModal, ExportModal } from "@/components/csv-import-export";

interface BirdsTabProps {
  event: Event;
  eventId: string;
}

export function BirdsTab({ event, eventId }: BirdsTabProps) {
  const { selectedSeasonId } = useSeasonContext();
  const activeFeeScheme: FeeScheme | null = useMemo(() => {
    const seasons = (event as any).seasons as Array<{ isActive: boolean; feeScheme?: FeeScheme }> | undefined;
    if (!seasons) return null;
    const active = seasons.find((s) => s.isActive) ?? seasons[0];
    return active?.feeScheme ?? null;
  }, [event]);
  const queryClient = useQueryClient();
  const [editingItem, setEditingItem] = useState<EventInventoryItem | null>(null);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [detailBirdId, setDetailBirdId] = useState<number | null>(null);
  const [rfidFilter, setRfidFilter] = useState("");
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isPollActive, setIsPollActive] = useState(false);
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastScannedRef = useRef<string | null>(null);
  const pollStartedAtRef = useRef<string | null>(null);

  const [showDeleted, setShowDeleted] = useState(false);
  const { data, isPending, error, refetch } = useListEventInventoryItems(eventId, undefined, { deleted: showDeleted }, selectedSeasonId);

  const startPollScanner = useCallback(() => {
    setIsPollActive(true);
    lastScannedRef.current = null;
    pollStartedAtRef.current = new Date().toISOString();
    toast.success("Poll scanner started — scan a bird RFID to search");

    pollIntervalRef.current = setInterval(async () => {
      try {
        const res = await fetch("/api/scanner/poll", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ startedAt: pollStartedAtRef.current }),
        });
        const d = await res.json();
        if (d?.length > 0 && d[0].el && d[0].el !== lastScannedRef.current) {
          lastScannedRef.current = d[0].el;
          setRfidFilter(d[0].el);
        }
      } catch { /* silent */ }
    }, 2000);
  }, []);

  const stopPollScanner = useCallback(() => {
    if (pollIntervalRef.current) { clearInterval(pollIntervalRef.current); pollIntervalRef.current = null; }
    setIsPollActive(false);
    lastScannedRef.current = null;
    pollStartedAtRef.current = null;
    toast.info("Poll scanner stopped");
  }, []);

  const { isConnected: isSerial, connect: connectSerial, disconnect: disconnectSerial } =
    useWebSerial({ onScan: (rfid) => setRfidFilter(rfid) });
  useEffect(() => () => { disconnectSerial(); }, [disconnectSerial]);

  const [substituteItem, setSubstituteItem] = useState<EventInventoryItem | null>(null);
  const [isSubstituteOpen, setIsSubstituteOpen] = useState(false);

  const handleSubstitute = (item: EventInventoryItem) => {
    setSubstituteItem(item);
    setIsSubstituteOpen(true);
  };

  // Soft delete: the bird leaves this event only, and can be restored.
  const handleSetDeleted = async (item: EventInventoryItem, deleted: boolean) => {
    const band = shortBand(item.bird?.band) || "this bird";
    if (deleted && !confirm(`Remove ${band} from this event? Its fees are removed; bets on it are not cancelled.`)) return;
    try {
      toast.success(await setEntryDeleted(item.id, deleted));
      queryClient.invalidateQueries({ queryKey: ["event-inventory-items"] });
      queryClient.invalidateQueries({ queryKey: ["event-inventory"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Request failed");
    }
  };

  const handleEdit = (item: EventInventoryItem) => {
    setEditingItem(item);
    setIsEditDialogOpen(true);
  };

  const handleEditSuccess = () => {
    setEditingItem(null);
    refetch();
  };

  const handleAddSuccess = () => {
    refetch();
    queryClient.invalidateQueries({ queryKey: ["event-inventory"] });
  };

  const eventInventoryItems: EventInventoryItem[] = useMemo(
    () => data?.eventInventoryItems || [],
    [data]
  );

  // Optional columns: each toggle shows its column and enables its filter.
  const [show, setShow] = useState({ name: true, notes: false, classes: false, lostHistory: false });
  const [nameQ, setNameQ] = useState("");
  const [notesQ, setNotesQ] = useState("");
  const [classQ, setClassQ] = useState("all");
  const [lostQ, setLostQ] = useState<"all" | "has" | "none">("all");
  const toggle = (key: keyof typeof show, clear: () => void) => (on: boolean) => {
    setShow((s) => ({ ...s, [key]: on }));
    if (!on) clear();
  };

  const classCodes = useMemo(
    () => Array.from(new Set(eventInventoryItems.flatMap((i) => (i.raceClassEntries ?? []).map((e) => e.raceClass.code)))).sort(),
    [eventInventoryItems]
  );
  const visibleItems = useMemo(() => {
    const nq = nameQ.trim().toLowerCase();
    const oq = notesQ.trim().toLowerCase();
    return eventInventoryItems.filter((i) => {
      if (show.name && nq && !(i.bird?.birdName ?? "").toLowerCase().includes(nq)) return false;
      if (show.notes && oq && !(i.bird?.note ?? "").toLowerCase().includes(oq)) return false;
      if (show.classes && classQ !== "all" && !(i.raceClassEntries ?? []).some((e) => e.raceClass.code === classQ)) return false;
      if (show.lostHistory && lostQ !== "all" && birdHasLostHistory(i) !== (lostQ === "has")) return false;
      return true;
    });
  }, [eventInventoryItems, show, nameQ, notesQ, classQ, lostQ]);

  const columns = createBirdsColumns(handleEdit, setDetailBirdId, eventId, handleSubstitute, handleSetDeleted, show);

  if (isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-12 text-red-500">
        <p>Error loading birds</p>
      </div>
    );
  }

  const emptyState = rfidFilter ? (
    <div className="flex flex-col items-center gap-3 py-4">
      <p className="text-sm text-muted-foreground">No bird found with RFID <span className="font-mono font-medium">{rfidFilter}</span></p>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => { setRfidFilter(""); setIsAddDialogOpen(true); }}>
          <Plus className="h-4 w-4 mr-1" />Add a bird
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setRfidFilter("")}>
          Clear filter
        </Button>
      </div>
    </div>
  ) : eventInventoryItems.length === 0 ? (
    <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
      No birds registered yet.{" "}
      <button onClick={() => setIsAddDialogOpen(true)} className="text-primary underline underline-offset-2">
        Add birds now.
      </button>
    </div>
  ) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex justify-end gap-2">
        <ScannerButtons
          pollActive={isPollActive}
          onStartPoll={startPollScanner}
          onStopPoll={stopPollScanner}
          serialConnected={isSerial}
          onConnectSerial={connectSerial}
          onDisconnectSerial={disconnectSerial}
        />
        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setIsImportOpen(true)}>
          <Upload className="h-4 w-4" />Import
        </Button>
        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setIsExportOpen(true)}>
          <Download className="h-4 w-4" />Export
        </Button>
        <Button size="sm" className="gap-1.5" onClick={() => setIsAddDialogOpen(true)}>
          <Plus className="h-4 w-4" />
          Add Birds
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 border rounded-lg p-3 bg-muted/30">
        <div className="flex items-center gap-2">
          <Switch id="tgl-name" checked={show.name} onCheckedChange={toggle("name", () => setNameQ(""))} />
          <Label htmlFor="tgl-name">Name</Label>
          {show.name && (
            <Input className="h-8 w-40" placeholder="Search name…" value={nameQ} onChange={(e) => setNameQ(e.target.value)} />
          )}
        </div>
        <div className="flex items-center gap-2">
          <Switch id="tgl-notes" checked={show.notes} onCheckedChange={toggle("notes", () => setNotesQ(""))} />
          <Label htmlFor="tgl-notes">Notes</Label>
          {show.notes && (
            <Input className="h-8 w-40" placeholder="Search notes…" value={notesQ} onChange={(e) => setNotesQ(e.target.value)} />
          )}
        </div>
        <div className="flex items-center gap-2">
          <Switch id="tgl-classes" checked={show.classes} onCheckedChange={toggle("classes", () => setClassQ("all"))} />
          <Label htmlFor="tgl-classes">Classes</Label>
          {show.classes && (
            <Select value={classQ} onValueChange={setClassQ}>
              <SelectTrigger className="h-8 w-36"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All classes</SelectItem>
                {classCodes.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Switch id="tgl-deleted" checked={showDeleted} onCheckedChange={setShowDeleted} />
          <Label htmlFor="tgl-deleted">Show deleted</Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="tgl-lost" checked={show.lostHistory} onCheckedChange={toggle("lostHistory", () => setLostQ("all"))} />
          <Label htmlFor="tgl-lost">Lost history</Label>
          {show.lostHistory && (
            <Select value={lostQ} onValueChange={(v) => setLostQ(v as "all" | "has" | "none")}>
              <SelectTrigger className="h-8 w-36"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any</SelectItem>
                <SelectItem value="has">Has lost history</SelectItem>
                <SelectItem value="none">No lost history</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      <DataTable
        tableId="event-birds"
        columns={columns}
        data={visibleItems}
        filterableColumns={[
          { id: "breeder", title: "Breeder" },
          { id: "birdName", title: "Bird Name" },
          { id: "band", title: "Full Band" },
          { id: "color", title: "Color" },
          { id: "rfid", title: "RFID" },
          { id: "band1", title: "Assoc" },
          { id: "band2", title: "Year" },
          { id: "band3", title: "Letter" },
          { id: "band4", title: "Number" },
        ]}
        externalFilterValue={rfidFilter || undefined}
        externalFilterColumn={rfidFilter ? "rfid" : undefined}
        emptyState={emptyState}
        onRowClick={(item) => { if (item.bird?.id) setDetailBirdId(item.bird.id); }}
        rowClickMode="action"
      />

      <EditBirdDialog
        open={isEditDialogOpen}
        onOpenChange={setIsEditDialogOpen}
        eventInventoryItem={editingItem}
        event={event}
        eventId={parseInt(eventId)}
        onSuccess={handleEditSuccess}
      />

      <AddBirdsDialog
        open={isAddDialogOpen}
        onOpenChange={setIsAddDialogOpen}
        eventId={eventId}
        event={event}
        existingItems={eventInventoryItems}
        feeScheme={activeFeeScheme}
        onSuccess={handleAddSuccess}
      />

      <BirdDetailDialog
        open={detailBirdId !== null}
        onOpenChange={(o) => { if (!o) setDetailBirdId(null); }}
        birdId={detailBirdId}
        eventId={parseInt(eventId)}
      />

      <ImportModal
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
        previewUrl={`/api/admin/event/${eventId}/import-birds/preview`}
        commitUrl={`/api/admin/event/${eventId}/import-birds/commit`}
        templateFields="breeder_first_name,breeder_last_name,breeder_email,bird_name,band1,band2,band3,band4,color,sex,rfid,attention"
        templateFilename="birds-import-template.csv"
        previewColumns={[
          { key: "breederName", label: "Breeder" },
          { key: "breederAction", label: "Breeder Action", render: (r) => {
            const a = r.breederAction as string;
            if (a === "existing_email") return <span className="text-xs text-blue-600">match email</span>;
            if (a === "existing_name") return <span className="text-xs text-blue-600">match name</span>;
            if (a === "create") return <span className="text-xs text-green-600">create new</span>;
            return null;
          }},
          { key: "band", label: "Band" },
          { key: "birdName", label: "Bird Name" },
          { key: "color", label: "Color" },
        ]}
        onSuccess={() => { refetch(); queryClient.invalidateQueries({ queryKey: ["event-inventory"] }); }}
      />

      <SubstitutionDialog
        item={substituteItem}
        open={isSubstituteOpen}
        onOpenChange={setIsSubstituteOpen}
        onDone={() => {
          refetch();
          queryClient.invalidateQueries({ queryKey: ["event-inventory"] });
        }}
      />

      <ExportModal
        open={isExportOpen}
        onOpenChange={setIsExportOpen}
        fields={[
          { key: "breeder_name", label: "Breeder Name" },
          { key: "breeder_email", label: "Breeder Email" },
          { key: "bird_name", label: "Bird Name" },
          { key: "band", label: "Band (full)" },
          { key: "band1", label: "Federation (band1)" },
          { key: "band2", label: "Year (band2)" },
          { key: "band3", label: "Letters (band3)" },
          { key: "band4", label: "Number (band4)" },
          { key: "color", label: "Color" },
          { key: "sex", label: "Sex" },
          { key: "rfid", label: "RFID" },
          { key: "attention", label: "Attention" },
          { key: "is_backup", label: "Backup" },
        ]}
        exportUrl={(fields) => `/api/admin/event/${eventId}/export-birds?fields=${fields.join(",")}`}
        filename={`birds-event-${eventId}.csv`}
      />
    </div>
  );
}


// ============================================================
// SHARED: Bird checklist used by event + season modes
// ============================================================
function BirdChecklist({
  items,
  loading,
  selectedBirdIds,
  onToggle,
  onToggleAll,
  emptyMsg,
}: {
  items: any[];
  loading: boolean;
  selectedBirdIds: Set<number>;
  onToggle: (id: number) => void;
  onToggleAll: () => void;
  emptyMsg: string;
}) {
  if (loading) return (
    <div className="space-y-2">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  );
  if (items.length === 0) return (
    <p className="text-sm text-muted-foreground border rounded-lg p-4 text-center">{emptyMsg}</p>
  );
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label>Birds <span className="text-muted-foreground font-normal">({selectedBirdIds.size} selected)</span></Label>
        <Button type="button" variant="ghost" size="sm" onClick={onToggleAll}>
          {selectedBirdIds.size === items.length ? "Deselect All" : "Select All"}
        </Button>
      </div>
      <div className="border rounded-lg divide-y max-h-[280px] overflow-y-auto">
        {items.map((item: any) => {
          const bird = item.bird;
          const breeder = item.eventInventory?.breeder;
          const breederName = [breeder?.firstName, breeder?.lastName].filter(Boolean).join(" ");
          return (
            <label key={bird.id} className="flex items-center gap-3 p-2.5 hover:bg-muted/50 cursor-pointer">
              <Checkbox checked={selectedBirdIds.has(bird.id)} onCheckedChange={() => onToggle(bird.id)} />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{bird.birdName || "Unnamed"}</p>
                <p className="text-xs text-muted-foreground font-mono truncate">
                  {shortBand(bird.band || [bird.band1, bird.band2, bird.band3, bird.band4].filter(Boolean).join("-"))}
                </p>
              </div>
              <div className="text-right shrink-0">
                <span className="text-xs text-muted-foreground">{bird.color || ""}</span>
                {breederName && <p className="text-xs text-muted-foreground">{breederName}</p>}
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================
// ADD BIRDS DIALOG — three modes
// ============================================================

type AddMode = "new" | "event" | "season";

const INIT_YEAR = String(new Date().getFullYear()).slice(-2);

// ponytail: placeholder until add-bird-form component is wired in
function birdFormReducer(s: AddBirdFormState, patch: Partial<AddBirdFormState>): AddBirdFormState {
  return { ...s, ...patch };
}

function makeBirdFormSetters(dispatch: React.Dispatch<Partial<AddBirdFormState>>) {
  const keys = Object.keys(createAddBirdFormState()) as (keyof AddBirdFormState)[];
  return Object.fromEntries(
    keys.map((k) => [
      `set${k.charAt(0).toUpperCase()}${k.slice(1)}`,
      (v: AddBirdFormState[typeof k]) => dispatch({ [k]: v } as Partial<AddBirdFormState>),
    ])
  ) as any;
}

function AddBirdsDialog({
  open,
  onOpenChange,
  eventId,
  event,
  existingItems,
  feeScheme,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventId: string;
  event: Event;
  existingItems: EventInventoryItem[];
  feeScheme: FeeScheme | null;
  onSuccess: () => void;
}) {
  const [mode, setMode] = useState<AddMode | "">("");
  const { selectedSeasonId } = useSeasonContext();
  const registerMutation = useRegisterBirdToEvent(eventId, selectedSeasonId);
  const bandNumberRef = useRef<HTMLInputElement>(null);
  const [breederId, setBreederId] = useState("");

  const [birdState, birdDispatch] = useReducer(birdFormReducer, createAddBirdFormState());
  const birdSetters = makeBirdFormSetters(birdDispatch);

  // Auto-fill fees from feeScheme when breeder is selected
  useEffect(() => {
    if (!feeScheme || !breederId) return;
    const bid = parseInt(breederId);
    const count = existingItems.filter(
      (item) => item.eventInventory?.breederId === bid && !item.replacedItemId
    ).length;
    const birdFeeItem = feeScheme.birdFeeItems?.find((b) => b.birdNo === count + 1);
    const perchFee = birdFeeItem?.birdFee ?? null;
    const hotspotFee =
      (feeScheme.hotSpot1Fee ?? 0) +
      (feeScheme.hotSpot2Fee ?? 0) +
      (feeScheme.hotSpot3Fee ?? 0) +
      (feeScheme.hotSpotFinalFee ?? 0);
    birdDispatch({
      perchFeeValue: perchFee != null ? String(perchFee) : "",
      entryFeeValue: feeScheme.entryFee != null ? String(feeScheme.entryFee) : "",
      hotSpotFeeValue: hotspotFee > 0 ? String(hotspotFee) : "",
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [breederId, feeScheme]);

  // RFID poll scanner
  const [rfidPolling, setRfidPolling] = useState(false);
  const rfidPollRef = useRef<NodeJS.Timeout | null>(null);
  const rfidPollStartRef = useRef<string | null>(null);
  const rfidLastRef = useRef<string | null>(null);

  const startRfidPoll = useCallback(() => {
    if (rfidPollRef.current) return;
    setRfidPolling(true);
    rfidLastRef.current = null;
    rfidPollStartRef.current = new Date().toISOString();
    toast.success("Scanner connected");
    rfidPollRef.current = setInterval(async () => {
      try {
        const res = await fetch("/api/scanner/poll", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ startedAt: rfidPollStartRef.current }),
        });
        const d = await res.json();
        if (d?.length > 0 && d[0].el && d[0].el !== rfidLastRef.current) {
          rfidLastRef.current = d[0].el;
          birdDispatch({ rfid: d[0].el });
          stopRfidPoll();
        }
      } catch { /* silent */ }
    }, 2000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopRfidPoll = useCallback(() => {
    if (rfidPollRef.current) { clearInterval(rfidPollRef.current); rfidPollRef.current = null; }
    setRfidPolling(false);
  }, []);

  useEffect(() => {
    if (!open) stopRfidPoll();
    return () => stopRfidPoll();
  }, [open, stopRfidPoll]);

  const eventBreeders = useMemo(() => {
    const seen = new Map<number, { id: number; firstName: string | null; lastName: string | null }>();
    for (const item of existingItems) {
      const b = (item as any).eventInventory?.breeder;
      if (b?.id && !seen.has(b.id)) seen.set(b.id, b);
    }
    return [...seen.values()].sort((a, b) => (a.lastName || "").localeCompare(b.lastName || ""));
  }, [existingItems]);

  // mode=event state
  const addMutation = useAddBirdsToEvent(eventId, selectedSeasonId);
  const [sourceEventId, setSourceEventId] = useState("");
  const [selectedBirdIds, setSelectedBirdIds] = useState<Set<number>>(new Set());
  const { data: eventsData } = useListEvents({ params: mode === "event" ? {} : undefined });
  const allEvents: any[] = eventsData?.events || [];
  const otherEvents = allEvents.filter((e: any) => String(e.id) !== eventId);
  const { data: sourceEventData, isPending: loadingEventSource } = useListEventInventoryItems(sourceEventId || 0);
  const sourceEventItems: any[] = sourceEventData?.eventInventoryItems || [];

  // mode=season state
  const [sourceSeasonId, setSourceSeasonId] = useState("");
  const [selectedSeasonBirdIds, setSelectedSeasonBirdIds] = useState<Set<number>>(new Set());
  const { data: seasonsData, isPending: loadingSeasons } = useApiQuery({
    endpoint: "/api/admin/seasons",
    queryKey: ["all-seasons"],
    enabled: mode === "season",
  });
  const allSeasons: any[] = (seasonsData as any)?.seasons || [];
  const { data: sourceSeasonData, isPending: loadingSeasonSource } = useListEventInventoryItemsBySeason(
    sourceSeasonId ? parseInt(sourceSeasonId) : null
  );
  const sourceSeasonItems: any[] = sourceSeasonData?.eventInventoryItems || [];

  const existingBirdIds = useMemo(
    () => new Set(existingItems.map((i) => i.bird?.id).filter(Boolean)),
    [existingItems]
  );
  const availableEventBirds = useMemo(
    () => sourceEventItems.filter((item: any) => item.bird && !existingBirdIds.has(item.bird.id)),
    [sourceEventItems, existingBirdIds]
  );
  const availableSeasonBirds = useMemo(
    () => sourceSeasonItems.filter((item: any) => item.bird && !existingBirdIds.has(item.bird.id)),
    [sourceSeasonItems, existingBirdIds]
  );

  const resetAll = () => {
    stopRfidPoll();
    setMode("");
    setBreederId("");
    birdDispatch(createAddBirdFormState());
    setSourceEventId(""); setSelectedBirdIds(new Set());
    setSourceSeasonId(""); setSelectedSeasonBirdIds(new Set());
  };

  const toggleBird = (set: Set<number>, setFn: (s: Set<number>) => void, id: number) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    setFn(next);
  };

  const validate = () => {
    if (!breederId) { toast.error("Select a breeder"); return false; }
    const err = validateAddBirdForm(birdState);
    if (err) { toast.error(err); return false; }
    return true;
  };

  const handleAddAnother = async () => {
    if (!validate()) return;
    try {
      await registerMutation.mutateAsync(buildAddBirdPayload(birdState, parseInt(breederId)));
      toast.success("Bird registered");
      onSuccess();
      const parsed = parseInt(birdState.band4);
      const kept = { band1: birdState.band1, band2: birdState.band2, band3: birdState.band3 };
      birdDispatch({ ...createAddBirdFormState(), ...kept, band4: isNaN(parsed) ? "" : String(parsed + 1) });
      setTimeout(() => bandNumberRef.current?.focus(), 0);
    } catch (error: any) {
      toast.error(error?.message || "Failed to register bird");
    }
  };

  const handleRegister = async () => {
    if (!validate()) return;
    try {
      await registerMutation.mutateAsync(buildAddBirdPayload(birdState, parseInt(breederId)));
      toast.success("Bird registered");
      resetAll();
      onOpenChange(false);
      onSuccess();
    } catch (error: any) {
      toast.error(error?.message || "Failed to register bird");
    }
  };

  const handleSubmitFromEvent = async () => {
    if (selectedBirdIds.size === 0) { toast.error("Select at least one bird"); return; }
    try {
      const res = await addMutation.mutateAsync({ birdIds: [...selectedBirdIds] });
      toast.success((res as any)?.message || "Birds added");
      resetAll(); onOpenChange(false); onSuccess();
    } catch (error: any) { toast.error(error?.message || "Failed to add birds"); }
  };

  const handleSubmitFromSeason = async () => {
    if (selectedSeasonBirdIds.size === 0) { toast.error("Select at least one bird"); return; }
    try {
      const res = await addMutation.mutateAsync({ birdIds: [...selectedSeasonBirdIds] });
      toast.success((res as any)?.message || "Birds added");
      resetAll(); onOpenChange(false); onSuccess();
    } catch (error: any) { toast.error(error?.message || "Failed to add birds"); }
  };

  const isSubmitting = registerMutation.isPending || addMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) resetAll(); onOpenChange(v); }}>
      <DialogContent className="max-w-5xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Add Birds</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 overflow-y-auto flex-1 pr-1">
          {/* Mode selector */}
          <div className="space-y-2">
            <Label>How would you like to add birds?</Label>
            <Select value={mode} onValueChange={(v) => { resetAll(); setMode(v as AddMode); }}>
              <SelectTrigger><SelectValue placeholder="Select an option…" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="new">Register New Bird</SelectItem>
                <SelectItem value="event">From Past Event</SelectItem>
                <SelectItem value="season">From Past Season</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* ── Register New Bird ── */}
          {mode === "new" && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Breeder</Label>
                <Select value={breederId} onValueChange={setBreederId}>
                  <SelectTrigger><SelectValue placeholder="Select breeder" /></SelectTrigger>
                  <SelectContent>
                    {eventBreeders.map((b) => (
                      <SelectItem key={b.id} value={String(b.id)}>
                        {[b.firstName, b.lastName].filter(Boolean).join(" ") || `Breeder #${b.id}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <AddBirdForm
                state={birdState}
                setters={birdSetters}
                bettingScheme={event.bettingScheme ?? null}
                showFees={!!feeScheme}
                showClasses
                bandNumberRef={bandNumberRef}
                rfidPolling={rfidPolling}
                onStartRfidPoll={startRfidPoll}
                onStopRfidPoll={stopRfidPoll}
              />
            </div>
          )}

          {/* Mode: From Past Event */}
          {mode === "event" && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Source Event</Label>
                <Select value={sourceEventId} onValueChange={(id) => { setSourceEventId(id); setSelectedBirdIds(new Set()); }}>
                  <SelectTrigger><SelectValue placeholder="Select an event" /></SelectTrigger>
                  <SelectContent>
                    {otherEvents.map((e: any) => (
                      <SelectItem key={e.id} value={String(e.id)}>
                        {e.eventName || e.name || `Event #${e.id}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {sourceEventId && (
                <BirdChecklist
                  items={availableEventBirds}
                  loading={loadingEventSource}
                  selectedBirdIds={selectedBirdIds}
                  onToggle={(id) => toggleBird(selectedBirdIds, setSelectedBirdIds, id)}
                  onToggleAll={() => {
                    if (selectedBirdIds.size === availableEventBirds.length) setSelectedBirdIds(new Set());
                    else setSelectedBirdIds(new Set(availableEventBirds.map((i: any) => i.bird.id)));
                  }}
                  emptyMsg={sourceEventItems.length === 0 ? "No birds in this event" : "All birds already in current event"}
                />
              )}
            </div>
          )}

          {/* Mode: From Past Season */}
          {mode === "season" && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Source Season</Label>
                {loadingSeasons ? (
                  <Skeleton className="h-10 w-full" />
                ) : (
                  <Select value={sourceSeasonId} onValueChange={(id) => { setSourceSeasonId(id); setSelectedSeasonBirdIds(new Set()); }}>
                    <SelectTrigger><SelectValue placeholder="Select a season" /></SelectTrigger>
                    <SelectContent>
                      {allSeasons.map((s: any) => (
                        <SelectItem key={s.id} value={String(s.id)}>
                          {s.name} — {s.event?.name || `Event #${s.eventId}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              {sourceSeasonId && (
                <BirdChecklist
                  items={availableSeasonBirds}
                  loading={loadingSeasonSource}
                  selectedBirdIds={selectedSeasonBirdIds}
                  onToggle={(id) => toggleBird(selectedSeasonBirdIds, setSelectedSeasonBirdIds, id)}
                  onToggleAll={() => {
                    if (selectedSeasonBirdIds.size === availableSeasonBirds.length) setSelectedSeasonBirdIds(new Set());
                    else setSelectedSeasonBirdIds(new Set(availableSeasonBirds.map((i: any) => i.bird.id)));
                  }}
                  emptyMsg={sourceSeasonItems.length === 0 ? "No birds in this season" : "All birds already in current event"}
                />
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => { resetAll(); onOpenChange(false); }}>Cancel</Button>
          {mode === "new" && (
            <Button type="button" variant="secondary" onClick={handleAddAnother} disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : "Add Another Bird"}
            </Button>
          )}
          {mode === "new" && (
            <Button onClick={handleRegister} disabled={isSubmitting}>
              {isSubmitting ? "Registering…" : "Register Bird"}
            </Button>
          )}
          {mode === "event" && (
            <Button onClick={handleSubmitFromEvent} disabled={isSubmitting || selectedBirdIds.size === 0}>
              {isSubmitting ? "Adding…" : `Add ${selectedBirdIds.size} Bird${selectedBirdIds.size !== 1 ? "s" : ""}`}
            </Button>
          )}
          {mode === "season" && (
            <Button onClick={handleSubmitFromSeason} disabled={isSubmitting || selectedSeasonBirdIds.size === 0}>
              {isSubmitting ? "Adding…" : `Add ${selectedSeasonBirdIds.size} Bird${selectedSeasonBirdIds.size !== 1 ? "s" : ""}`}
            </Button>
          )}
          {!mode && <Button disabled>Add Birds</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
