// app/dashboard/admin/caso/[id]/page.tsx
"use client";

import { useState, useEffect, Suspense } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  DashboardLayout,
  DashboardContentSkeleton,
} from "@/components/dashboard/DashboardLayout";
import { useAuth } from "@/context/AuthContext";
import { db, storage } from "@/lib/firebase/config";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import {
  ref,
  uploadBytes,
  getDownloadURL,
  deleteObject,
} from "firebase/storage";
import {
  AddOnType,
  ApplicationStatus,
  CoApplicantItem,
  CoApplicantRelationship,
  InternalNoteCategory,
  InternalNoteItem,
  OfficialDeliverableItem,
  PlanTier,
  RescheduleStatus,
  ScheduledMeetingItem,
  SmartFormData,
  UserProfile,
  VaultDocumentItem,
  VisaApplication,
} from "@/types/visa";
import {
  ADDON_CATALOG,
  buildAuditLogEntry,
  buildCoApplicantItem,
  calculateApplicationMetrics,
  countFilledFormFields,
  downloadMeetingIcs,
  formatDisplayName,
  getAddOnLabel,
  getDefaultDocumentsByDestination,
  getDefaultDocumentsForApplicant,
  getGoogleCalendarUrl,
  hasRescheduleFeature,
  isRescheduleOnlyPlan,
  recordSystemLog,
  sendInternalNotification,
  sendTransactionalEmail,
} from "@/lib/firebase/db";
import {
  ArrowLeft,
  ShieldAlert,
  Check,
  CheckCircle2,
  XCircle,
  Eye,
  EyeOff,
  Lock,
  UploadCloud,
  Video,
  Trash2,
  ExternalLink,
  FolderLock,
  FileText,
  Calendar,
  CalendarClock,
  CalendarPlus,
  AlertCircle,
  UserCheck,
  UserPlus,
  Users,
  Mail,
  Clock,
  History,
  X,
  Download,
  FileCheck2,
  PlusCircle,
  SlidersHorizontal,
  Save,
  MessageSquare,
  Pin,
  Send,
} from "lucide-react";

type CaseWorkspaceTab =
  | "expediente"
  | "radar"
  | "entregables"
  | "notas"
  | "plan_auditoria";

const inputClass =
  "h-11 w-full rounded-xl bg-brand-platinum/50 border border-brand-charcoal/15 px-3.5 text-sm font-sans text-brand-charcoal focus:bg-brand-white focus:border-brand-red focus:outline-none transition-all";

const RELATIONSHIPS: CoApplicantRelationship[] = [
  "Cónyuge / Pareja",
  "Hijo / Hija",
  "Padre / Madre",
  "Hermano / Hermana",
  "Acompañante",
];

function renderAddOnIcon(
  addon: AddOnType,
  className = "h-3.5 w-3.5 shrink-0"
) {
  return addon === "adelanto_cita" ? (
    <CalendarClock className={className} />
  ) : (
    <Video className={className} />
  );
}

function maskSensitiveValue(raw?: string): string {
  if (!raw || raw.trim().length === 0) return "Pendiente";
  const clean = raw.trim();
  if (clean.length <= 4) return "****";
  return `${"•".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

function isImagePreviewFile(fileName?: string, fileUrl?: string): boolean {
  const target = (fileName || fileUrl || "").split("?")[0].toLowerCase();
  return /\.(jpe?g|png|webp)$/.test(target);
}

function buildPurgedFormData(fd?: SmartFormData): SmartFormData {
  return {
    fullName: fd?.fullName || "",
    nationalId: "PURGADO (ZERO-TRUST)",
    passportNumber: "PURGADO (ZERO-TRUST)",
    monthlyIncomeCop: "PURGADO (ZERO-TRUST)",
    mobilePhone: "PURGADO (ZERO-TRUST)",
    homeAddress: "",
    employerOrBusinessName: "",
    jobTitle: "",
    workDescription: "",
    accommodationDetails: "",
    refusalExplanation: "",
    internationalTravelHistory: "",
  };
}

const NOTE_CATEGORY_META: Record<
  InternalNoteCategory,
  { label: string; badgeClass: string }
> = {
  handover: {
    label: "Traspaso / Handover",
    badgeClass: "bg-brand-charcoal text-white",
  },
  risk_214b: {
    label: "Riesgo / Perfil Consular",
    badgeClass: "bg-brand-red/15 text-brand-red border border-brand-red/30",
  },
  financial: {
    label: "Honorarios / Pagos",
    badgeClass:
      "bg-emerald-500/15 text-emerald-800 border border-emerald-500/30",
  },
  followup: {
    label: "Seguimiento Operativo",
    badgeClass: "bg-amber-500/15 text-amber-900 border border-amber-500/30",
  },
};

interface UnmaskedPiiFields {
  nationalId?: string;
  passportNumber?: string;
  monthlyIncomeCop?: string;
  mobilePhone?: string;
}

function AdminCaseWorkspaceContent() {
  const params = useParams();
  const router = useRouter();
  const caseId = String(params?.id || "");
  const { user, profile } = useAuth();

  const [appData, setAppData] = useState<VisaApplication | null>(null);
  const [staffList, setStaffList] = useState<UserProfile[]>([]);
  const [loadingCase, setLoadingCase] = useState(true);
  const [activeTab, setActiveTab] = useState<CaseWorkspaceTab | null>(null);

  // Selector de integrante para Expediente & Bóveda (Titular vs Acompañantes)
  const [selectedApplicantId, setSelectedApplicantId] =
    useState<string>("primary");

  // Notas Privadas Internas (Zero-Trust Staff Subcollection)
  const [internalNotes, setInternalNotes] = useState<InternalNoteItem[]>([]);
  const [newNoteContent, setNewNoteContent] = useState("");
  const [newNoteCategory, setNewNoteCategory] =
    useState<InternalNoteCategory>("handover");
  const [savingNote, setSavingNote] = useState(false);
  const [confirmingDeleteNoteId, setConfirmingDeleteNoteId] = useState<
    string | null
  >(null);

  // Revelado PII por integrante (cacheado en memoria)
  const [piiRevealed, setPiiRevealed] = useState(false);
  const [unmaskedPiiMap, setUnmaskedPiiMap] = useState<
    Record<string, UnmaskedPiiFields>
  >({});

  const [previewVaultDoc, setPreviewVaultDoc] =
    useState<VaultDocumentItem | null>(null);
  const [previewDeliverable, setPreviewDeliverable] =
    useState<OfficialDeliverableItem | null>(null);

  // Gestión de Plan & Add-ons con Doble Confirmación (Solo Admin)
  const [draftPlan, setDraftPlan] = useState<PlanTier>("Priority Pro");
  const [draftAddOns, setDraftAddOns] = useState<AddOnType[]>([]);
  const [confirmingServiceChange, setConfirmingServiceChange] = useState(false);
  const [savingServiceChange, setSavingServiceChange] = useState(false);

  // Gestión de Acompañantes del Grupo con Doble Confirmación (Solo Admin)
  const [newCoName, setNewCoName] = useState("");
  const [newCoRelationship, setNewCoRelationship] =
    useState<CoApplicantRelationship>("Cónyuge / Pareja");
  const [newCoIsMinor, setNewCoIsMinor] = useState(false);
  const [confirmingAddCo, setConfirmingAddCo] = useState(false);
  const [savingCoAction, setSavingCoAction] = useState(false);
  const [confirmingRemoveCoId, setConfirmingRemoveCoId] = useState<
    string | null
  >(null);

  // Control de Monitoreo de Adelanto de Cita
  const [rescheduleStatus, setRescheduleStatus] =
    useState<RescheduleStatus>("validating");
  const [originalDate, setOriginalDate] = useState("");
  const [targetWindow, setTargetWindow] = useState("");
  const [newConfirmedDate, setNewConfirmedDate] = useState("");
  const [monthsSaved, setMonthsSaved] = useState("");
  const [savingReschedule, setSavingReschedule] = useState(false);

  const [docFeedbackMap, setDocFeedbackMap] = useState<Record<string, string>>(
    {}
  );
  const [reviewingDocKey, setReviewingDocKey] = useState<string | null>(null);
  const [reviewActionType, setReviewActionType] = useState<
    "verified" | "rejected" | null
  >(null);

  const [deletingDocKey, setDeletingDocKey] = useState<string | null>(null);
  const [confirmingDeleteDocKey, setConfirmingDeleteDocKey] = useState<
    string | null
  >(null);

  const [delivLabel, setDelivLabel] = useState("");
  const [delivApplicantId, setDelivApplicantId] = useState<string>("all");
  const [delivFile, setDelivFile] = useState<File | null>(null);
  const [uploadingDeliv, setUploadingDeliv] = useState(false);

  const [meetTitle, setMeetTitle] = useState("");
  const [meetDateTime, setMeetDateTime] = useState("");
  const [meetUrl, setMeetUrl] = useState("");
  const [meetNotes, setMeetNotes] = useState("");
  const [savingMeet, setSavingMeet] = useState(false);

  const [purgingVault, setPurgingVault] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const isStaff = profile?.role === "admin" || profile?.role === "advisor";
  const isAdmin = profile?.role === "admin";

  const sortNotes = (notes: InternalNoteItem[]) =>
    [...notes].sort((a, b) => {
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });

  const fetchInternalNotes = async () => {
    if (!caseId) return;
    try {
      const notesSnap = await getDocs(
        collection(db, "applications", caseId, "internal_notes")
      );
      const list: InternalNoteItem[] = [];
      notesSnap.forEach((d) => list.push(d.data() as InternalNoteItem));
      setInternalNotes(sortNotes(list));
    } catch {}
  };

  const fetchCaseDetails = async () => {
    if (!caseId) return;
    setLoadingCase(true);
    try {
      const snap = await getDoc(doc(db, "applications", caseId));
      if (snap.exists()) {
        const data = snap.data() as VisaApplication;
        setAppData(data);
        setDraftPlan(data.planTier || "Priority Pro");
        setDraftAddOns(Array.isArray(data.addOns) ? data.addOns : []);
        setConfirmingServiceChange(false);

        setRescheduleStatus(data.rescheduleTracking?.status || "validating");
        setOriginalDate(data.rescheduleTracking?.originalDate || "");
        setTargetWindow(data.rescheduleTracking?.targetWindow || "");
        setNewConfirmedDate(data.rescheduleTracking?.newConfirmedDate || "");
        setMonthsSaved(data.rescheduleTracking?.monthsSaved || "");

        const validCoIds = new Set(
          (Array.isArray(data.coApplicants) ? data.coApplicants : []).map(
            (c) => c.id
          )
        );
        setSelectedApplicantId((prev) =>
          prev === "primary" || validCoIds.has(prev) ? prev : "primary"
        );

        setActiveTab((prev) => {
          const nextIsRescheduleOnly = isRescheduleOnlyPlan(data.planTier);
          const nextHasReschedule = hasRescheduleFeature(data);
          if (prev === null) {
            return nextIsRescheduleOnly ? "radar" : "expediente";
          }
          if (prev === "expediente" && nextIsRescheduleOnly) return "radar";
          if (prev === "radar" && !nextHasReschedule) return "expediente";
          return prev;
        });
      }

      const usersSnap = await getDocs(collection(db, "users"));
      const advisors: UserProfile[] = [];
      usersSnap.forEach((d) => {
        const u = d.data() as UserProfile;
        if (u.role === "admin" || u.role === "advisor") {
          advisors.push(u);
        }
      });
      setStaffList(advisors);

      await fetchInternalNotes();
    } catch {
      setErrorMsg("No se pudo cargar el expediente del cliente.");
    } finally {
      setLoadingCase(false);
    }
  };

  useEffect(() => {
    if (isStaff && caseId) {
      fetchCaseDetails();
    }
  }, [isStaff, caseId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreviewVaultDoc(null);
        setPreviewDeliverable(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const loadUnmaskedPiiForApplicant = async (
    applicantKey: string,
    logAccess: boolean
  ) => {
    if (!appData || !profile) return;
    const piiDocId = applicantKey === "primary" ? "vault" : `co_${applicantKey}`;

    if (!unmaskedPiiMap[applicantKey]) {
      try {
        const vaultSnap = await getDoc(
          doc(db, "applications", appData.id, "private_pii", piiDocId)
        );
        if (vaultSnap.exists()) {
          setUnmaskedPiiMap((prev) => ({
            ...prev,
            [applicantKey]: vaultSnap.data() as UnmaskedPiiFields,
          }));
        }
      } catch {}
    }

    if (logAccess) {
      const co = (appData.coApplicants || []).find((c) => c.id === applicantKey);
      const targetName = co
        ? `${formatDisplayName(co.fullName)} (${co.relationship})`
        : formatDisplayName(
            appData.formData?.fullName || appData.clientName || "Cliente"
          );

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: `Acceso a Bóveda Subcolección PII (private_pii/${piiDocId})`,
        outcome: "INFO",
        actorEmail: profile.email,
        actorName: profile.fullName,
        actorRole: profile.role,
        targetResource: `${targetName} (${appData.destination})`,
        details: `${formatDisplayName(
          profile.fullName
        )} descargó y reveló bajo demanda los campos sensibles de ${targetName}.`,
      });
    }
  };

  const handleSelectApplicantInWorkspace = async (nextApplicantId: string) => {
    setSelectedApplicantId(nextApplicantId);
    if (piiRevealed) {
      await loadUnmaskedPiiForApplicant(nextApplicantId, true);
    }
  };

  const handleToggleRevealPii = async () => {
    if (!appData || !profile) return;
    const nextState = !piiRevealed;
    setPiiRevealed(nextState);
    if (nextState) {
      await loadUnmaskedPiiForApplicant(selectedApplicantId, true);
    }
  };

  const handleCreateInternalNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appData || !profile || !user || !newNoteContent.trim() || savingNote) {
      return;
    }

    setSavingNote(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const noteId = `note_${Date.now()}_${Math.random()
        .toString(36)
        .substring(2, 6)}`;
      const cleanAuthor =
        formatDisplayName(profile.fullName || user.displayName) ||
        "Especialista";

      const notePayload: InternalNoteItem = {
        id: noteId,
        content: newNoteContent.trim(),
        category: newNoteCategory,
        pinned: false,
        authorId: user.uid,
        authorName: cleanAuthor,
        authorRole: profile.role,
        createdAt: now,
      };

      await setDoc(
        doc(db, "applications", appData.id, "internal_notes", noteId),
        notePayload
      );

      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      await recordSystemLog({
        category: "CASE_TRACEABILITY",
        eventType: `Nota Interna de Equipo (${NOTE_CATEGORY_META[newNoteCategory].label})`,
        outcome: "INFO",
        actorEmail: profile.email,
        actorName: cleanAuthor,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: `${cleanAuthor} registró una nota confidencial de handover en la subcolección internal_notes.`,
      });

      setNewNoteContent("");
      setInternalNotes((prev) => sortNotes([notePayload, ...prev]));
      setFeedback("Nota privada guardada en la bitácora interna del equipo.");
    } catch {
      setErrorMsg("No se pudo guardar la nota privada.");
    } finally {
      setSavingNote(false);
    }
  };

  const handleTogglePinNote = async (note: InternalNoteItem) => {
    if (!appData) return;
    const nextPinned = !note.pinned;
    try {
      await updateDoc(
        doc(db, "applications", appData.id, "internal_notes", note.id),
        {
          pinned: nextPinned,
          updatedAt: new Date().toISOString(),
        }
      );
      setInternalNotes((prev) =>
        sortNotes(
          prev.map((n) => (n.id === note.id ? { ...n, pinned: nextPinned } : n))
        )
      );
    } catch {
      setErrorMsg("No se pudo actualizar el fijado de la nota.");
    }
  };

  const handleDeleteInternalNote = async (noteId: string) => {
    if (!appData) return;
    try {
      await deleteDoc(
        doc(db, "applications", appData.id, "internal_notes", noteId)
      );
      setInternalNotes((prev) => prev.filter((n) => n.id !== noteId));
      setConfirmingDeleteNoteId(null);
      setFeedback("Nota interna eliminada.");
    } catch {
      setErrorMsg("No se pudo eliminar la nota interna.");
    }
  };

  const handleConfirmAddCoApplicant = async () => {
    if (!appData || !profile || !isAdmin || !newCoName.trim()) return;
    setSavingCoAction(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const newCoItem = buildCoApplicantItem(
        {
          id: `co_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          fullName: newCoName.trim(),
          relationship: newCoRelationship,
          isMinor: newCoIsMinor,
        },
        appData.destination,
        isRescheduleOnlyPlan(appData.planTier)
      );

      const currentCos = Array.isArray(appData.coApplicants)
        ? appData.coApplicants
        : [];
      const updatedCos = [...currentCos, newCoItem];

      const nextMetrics = calculateApplicationMetrics({
        ...appData,
        coApplicants: updatedCos,
      });

      const audit = buildAuditLogEntry(
        `Alta de Integrante en Grupo: ${newCoItem.fullName}`,
        `${cleanActor} agregó a ${newCoItem.fullName} (${
          newCoItem.relationship
        }${newCoItem.isMinor ? ", menor de edad" : ""}) con doble confirmación.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        coApplicants: updatedCos,
        progressPercentage: nextMetrics.progressPercentage,
        currentStep: nextMetrics.currentStep,
        status: nextMetrics.autoStatus,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: now,
      });

      if (appData.clientEmail) {
        await updateDoc(
          doc(db, "allowed_emails", appData.clientEmail.toLowerCase()),
          {
            coApplicants: updatedCos.map((c) => ({
              id: c.id,
              fullName: c.fullName,
              relationship: c.relationship,
              isMinor: c.isMinor,
            })),
          }
        ).catch(() => {});
      }

      await recordSystemLog({
        category: "IAM_GOVERNANCE",
        eventType: "Alta de Acompañante en Expediente Grupal (Doble Confirmación)",
        outcome: "SUCCESS",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} → + ${newCoItem.fullName}`,
        details: `Integrante "${newCoItem.fullName}" (${newCoItem.relationship}) agregado al grupo (${updatedCos.length + 1} integrantes totales).`,
      });

      await sendInternalNotification(
        appData.id,
        `Nuevo Integrante Habilitado: ${newCoItem.fullName}`,
        `Hemos añadido a ${newCoItem.fullName} (${newCoItem.relationship}) a tu expediente grupal. Ya puedes completar su formulario y subir sus documentos desde tu portal.`,
        "/dashboard/formulario"
      );

      setNewCoName("");
      setNewCoIsMinor(false);
      setConfirmingAddCo(false);
      setFeedback(
        `¡${newCoItem.fullName} añadido al grupo, auditado en el SIEM y notificado al titular!`
      );
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo agregar al acompañante.");
    } finally {
      setSavingCoAction(false);
    }
  };

  const handleConfirmRemoveCoApplicant = async (coToRemove: CoApplicantItem) => {
    if (!appData || !profile || !isAdmin) return;
    setSavingCoAction(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      for (const d of coToRemove.documents || []) {
        if (d.storagePath) {
          try {
            await deleteObject(ref(storage, d.storagePath));
          } catch {}
        }
      }

      try {
        await deleteDoc(
          doc(db, "applications", appData.id, "private_pii", `co_${coToRemove.id}`)
        );
      } catch {}

      const currentCos = Array.isArray(appData.coApplicants)
        ? appData.coApplicants
        : [];
      const updatedCos = currentCos.filter((c) => c.id !== coToRemove.id);

      const nextMetrics = calculateApplicationMetrics({
        ...appData,
        coApplicants: updatedCos,
      });

      const audit = buildAuditLogEntry(
        `Retiro de Integrante del Grupo: ${coToRemove.fullName}`,
        `${cleanActor} desvinculó a ${coToRemove.fullName} (${coToRemove.relationship}) y purgó sus soportes PII.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        coApplicants: updatedCos,
        progressPercentage: nextMetrics.progressPercentage,
        currentStep: nextMetrics.currentStep,
        status: nextMetrics.autoStatus,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: now,
      });

      if (appData.clientEmail) {
        await updateDoc(
          doc(db, "allowed_emails", appData.clientEmail.toLowerCase()),
          {
            coApplicants: updatedCos.map((c) => ({
              id: c.id,
              fullName: c.fullName,
              relationship: c.relationship,
              isMinor: c.isMinor,
            })),
          }
        ).catch(() => {});
      }

      await recordSystemLog({
        category: "IAM_GOVERNANCE",
        eventType: "Retiro de Acompañante del Expediente (Doble Confirmación)",
        outcome: "WARNING",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} → - ${coToRemove.fullName}`,
        details: `Se retiró a "${coToRemove.fullName}" del grupo y se purgaron sus datos PII y archivos.`,
      });

      setConfirmingRemoveCoId(null);
      setFeedback(`Integrante ${coToRemove.fullName} retirado del grupo.`);
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo retirar al integrante del grupo.");
    } finally {
      setSavingCoAction(false);
    }
  };

  const currentAddOns = Array.isArray(appData?.addOns) ? appData.addOns : [];
  const hasPendingServiceChanges = Boolean(
    appData &&
      (draftPlan !== appData.planTier ||
        draftAddOns.length !== currentAddOns.length ||
        draftAddOns.some((a) => !currentAddOns.includes(a)))
  );

  const handleDraftPlanChange = (nextPlan: PlanTier) => {
    setDraftPlan(nextPlan);
    setConfirmingServiceChange(false);
    if (nextPlan === "Adelanto de Cita") {
      setDraftAddOns((prev) => prev.filter((a) => a !== "adelanto_cita"));
    }
  };

  const handleToggleDraftAddOn = (addon: AddOnType) => {
    setConfirmingServiceChange(false);
    setDraftAddOns((prev) =>
      prev.includes(addon) ? prev.filter((a) => a !== addon) : [...prev, addon]
    );
  };

  const handleConfirmServiceChanges = async () => {
    if (!appData || !profile || !isAdmin || !hasPendingServiceChanges) return;

    setSavingServiceChange(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const nextIsRescheduleOnly = draftPlan === "Adelanto de Cita";
      const nextHasReschedule =
        nextIsRescheduleOnly || draftAddOns.includes("adelanto_cita");

      const existingDocs = Array.isArray(appData.documents)
        ? appData.documents
        : [];
      const nextDocuments =
        !nextIsRescheduleOnly && existingDocs.length === 0
          ? getDefaultDocumentsByDestination(appData.destination)
          : existingDocs;

      const existingCos = Array.isArray(appData.coApplicants)
        ? appData.coApplicants
        : [];
      const nextCoApplicants = existingCos.map((co) =>
        !nextIsRescheduleOnly &&
        (!Array.isArray(co.documents) || co.documents.length === 0)
          ? {
              ...co,
              documents: getDefaultDocumentsForApplicant(
                appData.destination,
                co.isMinor
              ),
            }
          : co
      );

      const nextVisaType = nextIsRescheduleOnly
        ? "Adelanto de Cita Consular — EE. UU. (B1/B2)"
        : appData.destination === "JAPAN"
        ? "Visa Turismo / Estancia Corta — Japón"
        : "Visa B1/B2 Turismo y Negocios — EE. UU.";

      const nextTracking = nextHasReschedule
        ? appData.rescheduleTracking || {
            status: "validating" as RescheduleStatus,
            updatedAt: now,
          }
        : appData.rescheduleTracking;

      const updatedPreview: VisaApplication = {
        ...appData,
        planTier: draftPlan,
        addOns: draftAddOns,
        documents: nextDocuments,
        coApplicants: nextCoApplicants,
        ...(nextTracking ? { rescheduleTracking: nextTracking } : {}),
      };

      const nextMetrics = calculateApplicationMetrics(updatedPreview);

      const addOnsBefore =
        currentAddOns.length > 0
          ? currentAddOns.map(getAddOnLabel).join(", ")
          : "Ninguno";
      const addOnsAfter =
        draftAddOns.length > 0
          ? draftAddOns.map(getAddOnLabel).join(", ")
          : "Ninguno";

      const changeSummary = `Plan: ${appData.planTier} → ${draftPlan} | Add-ons: [${addOnsBefore}] → [${addOnsAfter}].`;

      const audit = buildAuditLogEntry(
        "Actualización de Plan y Add-ons (Doble Confirmación)",
        changeSummary,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        planTier: draftPlan,
        addOns: draftAddOns,
        visaType: nextVisaType,
        documents: nextDocuments,
        ...(nextCoApplicants.length > 0
          ? { coApplicants: nextCoApplicants }
          : {}),
        ...(nextTracking ? { rescheduleTracking: nextTracking } : {}),
        progressPercentage: nextMetrics.progressPercentage,
        currentStep: nextMetrics.currentStep,
        status: nextMetrics.autoStatus,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: now,
      });

      await updateDoc(doc(db, "users", appData.userId || appData.id), {
        planTier: draftPlan,
        addOns: draftAddOns,
        updatedAt: now,
      }).catch(() => {});

      if (appData.clientEmail) {
        await updateDoc(
          doc(db, "allowed_emails", appData.clientEmail.toLowerCase()),
          {
            planTier: draftPlan,
            addOns: draftAddOns,
          }
        ).catch(() => {});
      }

      await recordSystemLog({
        category: "IAM_GOVERNANCE",
        eventType: "Cambio de Plan / Add-ons (Doble Confirmación Admin)",
        outcome: "SUCCESS",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: changeSummary,
      });

      await sendInternalNotification(
        appData.id,
        `Servicios Actualizados: ${draftPlan}`,
        draftAddOns.length > 0
          ? `Tu plan ahora es ${draftPlan} con Add-ons activos: ${addOnsAfter}. Ya puedes ver los módulos habilitados en tu portal.`
          : `Tu plan ha sido actualizado a ${draftPlan}. Ya puedes consultar los cambios en tu portal.`,
        "/dashboard"
      );

      if (appData.clientEmail) {
        await sendTransactionalEmail({
          to: appData.clientEmail,
          subject: `Actualización de tu Plan en Global Visa Consulting (${draftPlan})`,
          clientName,
          title: `Servicios Actualizados: ${draftPlan}`,
          message: `Nuestro equipo ha actualizado tu expediente al plan "${draftPlan}"${
            draftAddOns.length > 0
              ? ` con los siguientes Add-ons activos: ${addOnsAfter}`
              : ""
          }. Ingresa a tu portal para acceder a los nuevos módulos habilitados.`,
          ctaLabel: "Ir a mi Portal",
          ctaUrl: "/dashboard",
          actorEmail: profile.email,
          actorName: cleanActor,
          actorRole: profile.role,
        });
      }

      setConfirmingServiceChange(false);
      setFeedback(
        "Plan y Add-ons actualizados, auditados en el SIEM y notificados al cliente."
      );
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudieron aplicar los cambios de plan y Add-ons.");
    } finally {
      setSavingServiceChange(false);
    }
  };

  const handleSaveRescheduleTracking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appData || !profile) return;

    setSavingReschedule(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const previousStatus = appData.rescheduleTracking?.status || "validating";
      const nextTracking = {
        ...(appData.rescheduleTracking || {}),
        status: rescheduleStatus,
        originalDate: originalDate.trim(),
        targetWindow: targetWindow.trim(),
        newConfirmedDate: newConfirmedDate.trim(),
        monthsSaved: monthsSaved.trim(),
        updatedAt: now,
      };

      const nextMetrics = calculateApplicationMetrics({
        ...appData,
        rescheduleTracking: nextTracking,
      });

      const statusLabels: Record<RescheduleStatus, string> = {
        validating: "Validación de Acceso",
        monitoring: "Monitoreo Activo",
        rescheduled: "Cita Reprogramada",
      };

      const audit = buildAuditLogEntry(
        `Actualización Radar de Cita (${statusLabels[rescheduleStatus]})`,
        `Original: ${originalDate.trim() || "N/A"} | Nueva: ${
          newConfirmedDate.trim() || "En búsqueda"
        }${monthsSaved.trim() ? ` (${monthsSaved.trim()})` : ""}.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        rescheduleTracking: nextTracking,
        progressPercentage: nextMetrics.progressPercentage,
        currentStep: nextMetrics.currentStep,
        status: nextMetrics.autoStatus,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: now,
      });

      await recordSystemLog({
        category: "CASE_TRACEABILITY",
        eventType: `Radar de Adelanto de Cita (${statusLabels[rescheduleStatus]})`,
        outcome: "SUCCESS",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: `Estado: ${statusLabels[rescheduleStatus]} • Original: ${
          originalDate.trim() || "---"
        } • Nueva: ${newConfirmedDate.trim() || "---"}.`,
      });

      if (
        rescheduleStatus === "rescheduled" &&
        previousStatus !== "rescheduled"
      ) {
        await sendInternalNotification(
          appData.id,
          "¡Nueva Cita Consular Asegurada!",
          `Hemos adelantado tu cita para: ${
            newConfirmedDate.trim() || "nueva fecha confirmada"
          }. Ingresa a tu portal para ver el detalle.`,
          "/dashboard"
        );

        if (appData.clientEmail) {
          await sendTransactionalEmail({
            to: appData.clientEmail,
            subject: "¡Tu Cita Consular ha sido Adelantada!",
            clientName,
            title: "¡Nueva Cita Consular Asegurada!",
            message: `Excelentes noticias: hemos reprogramado tu cita consular para "${
              newConfirmedDate.trim() || "la nueva fecha confirmada"
            }"${
              monthsSaved.trim() ? ` (${monthsSaved.trim()})` : ""
            }. Ingresa a tu portal para revisar tu radar y descargar tu comprobante oficial.`,
            ctaLabel: "Ver mi Nueva Cita en el Portal",
            ctaUrl: "/dashboard",
            actorEmail: profile.email,
            actorName: cleanActor,
            actorRole: profile.role,
          });
        }
      }

      setFeedback("Radar de Adelanto de Cita actualizado correctamente.");
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo actualizar el monitoreo de cita.");
    } finally {
      setSavingReschedule(false);
    }
  };

  const handleAssignAdvisor = async (advisorUid: string) => {
    if (!appData || !profile) return;
    const selectedAdvisor = staffList.find((s) => s.uid === advisorUid);
    if (!selectedAdvisor) return;

    try {
      const cleanAdvName = formatDisplayName(selectedAdvisor.fullName);
      const advisorPhoto =
        selectedAdvisor.photoUrl || selectedAdvisor.photoURL || "";
      const audit = buildAuditLogEntry(
        "Asignación de Especialista Legal",
        `Caso asignado a ${cleanAdvName}.`,
        profile.fullName,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        assignedAdvisorId: selectedAdvisor.uid,
        assignedAdvisorName: cleanAdvName,
        assignedAdvisorEmail: selectedAdvisor.email,
        assignedAdvisorPhotoUrl: advisorPhoto,
        assignedAdvisorBookingUrl: selectedAdvisor.bookingUrl || "",
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "CASE_TRACEABILITY",
        eventType: "Asignación de Especialista Legal",
        outcome: "SUCCESS",
        actorEmail: profile.email,
        actorName: profile.fullName,
        actorRole: profile.role,
        targetResource: `${formatDisplayName(appData.clientName)} (${
          appData.destination
        })`,
        details: `Titularidad asignada a ${cleanAdvName}.`,
      });

      setFeedback(`Especialista ${cleanAdvName} asignado correctamente.`);
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo asignar el especialista.");
    }
  };

  const handleUpdateFinalConsularStatus = async (
    nextStatus: ApplicationStatus
  ) => {
    if (!appData || !profile) return;
    try {
      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const audit = buildAuditLogEntry(
        `Cambio de Estatus Consular: ${nextStatus.toUpperCase()}`,
        `El especialista actualizó el estado del trámite a ${nextStatus}.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        status: nextStatus,
        progressPercentage:
          nextStatus === "approved" || nextStatus === "rejected"
            ? 100
            : appData.progressPercentage,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "CASE_TRACEABILITY",
        eventType: `Cambio de Estatus Consular (${nextStatus.toUpperCase()})`,
        outcome: nextStatus === "rejected" ? "WARNING" : "SUCCESS",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: `Estado del expediente actualizado a [${nextStatus.toUpperCase()}].`,
      });

      if (appData.clientEmail) {
        await sendTransactionalEmail({
          to: appData.clientEmail,
          subject: `Actualización de tu Expediente Consular (${nextStatus.toUpperCase()})`,
          clientName,
          title: `Nuevo Estado: ${nextStatus.toUpperCase()}`,
          message: `Tu especialista legal (${cleanActor}) ha actualizado el estado de tu solicitud de visa a "${nextStatus.toUpperCase()}". Ingresa a tu portal para consultar los detalles.`,
          actorEmail: profile.email,
          actorName: cleanActor,
          actorRole: profile.role,
        });
      }

      setFeedback(
        `Estatus actualizado a ${nextStatus.toUpperCase()} y notificado.`
      );
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo cambiar el estatus del expediente.");
    }
  };

  const handleReviewDocument = async (
    docItem: VaultDocumentItem,
    verdict: "verified" | "rejected"
  ) => {
    if (!appData || !profile) return;

    const feedbackKey = `${selectedApplicantId}_${docItem.id}`;
    const customFeedback = (docFeedbackMap[feedbackKey] || "").trim();
    if (verdict === "rejected" && !customFeedback) {
      setErrorMsg(
        "Por favor escribe una observación indicando al cliente qué debe ajustar en el documento."
      );
      return;
    }

    setReviewingDocKey(feedbackKey);
    setReviewActionType(verdict);
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const cleanActor = formatDisplayName(profile.fullName);
      const primaryClientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const currentCos = Array.isArray(appData.coApplicants)
        ? appData.coApplicants
        : [];
      const targetCo =
        selectedApplicantId === "primary"
          ? null
          : currentCos.find((c) => c.id === selectedApplicantId) || null;

      const targetMemberLabel = targetCo
        ? `${formatDisplayName(targetCo.fullName)} (${targetCo.relationship})`
        : primaryClientName;

      const baseDocs: VaultDocumentItem[] = targetCo
        ? Array.isArray(targetCo.documents) && targetCo.documents.length > 0
          ? targetCo.documents
          : getDefaultDocumentsForApplicant(appData.destination, targetCo.isMinor)
        : Array.isArray(appData.documents) && appData.documents.length > 0
        ? appData.documents
        : getDefaultDocumentsByDestination(appData.destination);

      const updatedDocs = baseDocs.map((d) =>
        d.id === docItem.id
          ? {
              ...d,
              status: verdict,
              feedback:
                verdict === "rejected"
                  ? customFeedback
                  : "Verificado conforme a norma consular.",
              reviewedBy: cleanActor,
            }
          : d
      );

      const audit = buildAuditLogEntry(
        `Dictamen Bóveda PII (${
          verdict === "verified" ? "VERIFICADO" : "RECHAZADO"
        }): ${docItem.title}${targetCo ? ` — ${targetCo.fullName}` : ""}`,
        verdict === "rejected"
          ? `Motivo de ajuste (${targetMemberLabel}): ${customFeedback}`
          : `Documento de ${targetMemberLabel} validado por ${cleanActor}.`,
        cleanActor,
        profile.role
      );

      if (targetCo) {
        const updatedCos = currentCos.map((c) =>
          c.id === targetCo.id
            ? { ...c, documents: updatedDocs, updatedAt: now }
            : c
        );
        const nextMetrics = calculateApplicationMetrics({
          ...appData,
          coApplicants: updatedCos,
        });
        await updateDoc(doc(db, "applications", appData.id), {
          coApplicants: updatedCos,
          progressPercentage: nextMetrics.progressPercentage,
          currentStep: nextMetrics.currentStep,
          status: nextMetrics.autoStatus,
          auditLogs: [audit, ...(appData.auditLogs || [])],
          updatedAt: now,
        });
      } else {
        const nextMetrics = calculateApplicationMetrics({
          ...appData,
          documents: updatedDocs,
        });
        await updateDoc(doc(db, "applications", appData.id), {
          documents: updatedDocs,
          progressPercentage: nextMetrics.progressPercentage,
          currentStep: nextMetrics.currentStep,
          status: nextMetrics.autoStatus,
          auditLogs: [audit, ...(appData.auditLogs || [])],
          updatedAt: now,
        });
      }

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: `Auditoría de Soporte PII (${
          verdict === "verified" ? "Verificado" : "Rechazado"
        })`,
        outcome: verdict === "verified" ? "SUCCESS" : "WARNING",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${targetMemberLabel} - ${docItem.title}`,
        details:
          verdict === "verified"
            ? `Soporte "${docItem.title}" de ${targetMemberLabel} aprobado.`
            : `Soporte "${docItem.title}" de ${targetMemberLabel} rechazado: ${customFeedback}`,
      });

      const docTitleWithMember = targetCo
        ? `${docItem.title} (${formatDisplayName(targetCo.fullName)})`
        : docItem.title;

      await sendInternalNotification(
        appData.id,
        verdict === "verified"
          ? `Documento Verificado: ${docTitleWithMember}`
          : `Ajuste Requerido: ${docTitleWithMember}`,
        verdict === "verified"
          ? `Tu especialista legal aprobó "${docTitleWithMember}" en la Bóveda.`
          : `Observación en "${docTitleWithMember}": ${customFeedback}`,
        "/dashboard/boveda"
      );

      if (appData.clientEmail) {
        await sendTransactionalEmail({
          to: appData.clientEmail,
          subject:
            verdict === "verified"
              ? `✓ Soporte Verificado: ${docTitleWithMember}`
              : `⚠️ Ajuste Requerido en Bóveda: ${docTitleWithMember}`,
          clientName: primaryClientName,
          title:
            verdict === "verified"
              ? `Documento Aprobado: ${docTitleWithMember}`
              : `Observación Legal en: ${docTitleWithMember}`,
          message:
            verdict === "verified"
              ? `Tu especialista legal (${cleanActor}) ha auditado y verificado satisfactoriamente el documento "${docTitleWithMember}".`
              : `Tu especialista legal revisó "${docTitleWithMember}" e indicó el siguiente ajuste necesario: "${customFeedback}". Por favor sube la versión corregida en tu Bóveda Documental.`,
          ctaLabel: "Ir a mi Bóveda Criptográfica",
          ctaUrl: "/dashboard/boveda",
          actorEmail: profile.email,
          actorName: cleanActor,
          actorRole: profile.role,
        });
      }

      setFeedback(`Dictamen guardado y notificado al cliente.`);
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo guardar el dictamen del documento.");
    } finally {
      setReviewingDocKey(null);
      setReviewActionType(null);
    }
  };

  const handleDeleteSingleDocument = async (docItem: VaultDocumentItem) => {
    if (!appData || !profile) return;

    const docKey = `${selectedApplicantId}_${docItem.id}`;
    setDeletingDocKey(docKey);
    try {
      if (docItem.storagePath) {
        try {
          await deleteObject(ref(storage, docItem.storagePath));
        } catch {}
      }

      const now = new Date().toISOString();
      const cleanActor = formatDisplayName(profile.fullName);
      const primaryClientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const currentCos = Array.isArray(appData.coApplicants)
        ? appData.coApplicants
        : [];
      const targetCo =
        selectedApplicantId === "primary"
          ? null
          : currentCos.find((c) => c.id === selectedApplicantId) || null;

      const targetMemberLabel = targetCo
        ? `${formatDisplayName(targetCo.fullName)} (${targetCo.relationship})`
        : primaryClientName;

      const baseDocs: VaultDocumentItem[] = targetCo
        ? Array.isArray(targetCo.documents) && targetCo.documents.length > 0
          ? targetCo.documents
          : getDefaultDocumentsForApplicant(appData.destination, targetCo.isMinor)
        : Array.isArray(appData.documents) && appData.documents.length > 0
        ? appData.documents
        : getDefaultDocumentsByDestination(appData.destination);

      const updatedDocs: VaultDocumentItem[] = baseDocs.map((d) =>
        d.id === docItem.id
          ? {
              ...d,
              status: "pending",
              fileName: "",
              fileUrl: "",
              storagePath: "",
              feedback: "",
            }
          : d
      );

      const audit = buildAuditLogEntry(
        `Eliminación Individual de Soporte: ${docItem.title}${
          targetCo ? ` (${targetCo.fullName})` : ""
        }`,
        `Archivo de ${targetMemberLabel} eliminado de Storage y restablecido a pendiente por ${cleanActor}.`,
        cleanActor,
        profile.role
      );

      if (targetCo) {
        const updatedCos = currentCos.map((c) =>
          c.id === targetCo.id
            ? { ...c, documents: updatedDocs, updatedAt: now }
            : c
        );
        const nextMetrics = calculateApplicationMetrics({
          ...appData,
          coApplicants: updatedCos,
        });
        await updateDoc(doc(db, "applications", appData.id), {
          coApplicants: updatedCos,
          progressPercentage: nextMetrics.progressPercentage,
          currentStep: nextMetrics.currentStep,
          status: nextMetrics.autoStatus,
          auditLogs: [audit, ...(appData.auditLogs || [])],
          updatedAt: now,
        });
      } else {
        const nextMetrics = calculateApplicationMetrics({
          ...appData,
          documents: updatedDocs,
        });
        await updateDoc(doc(db, "applications", appData.id), {
          documents: updatedDocs,
          progressPercentage: nextMetrics.progressPercentage,
          currentStep: nextMetrics.currentStep,
          status: nextMetrics.autoStatus,
          auditLogs: [audit, ...(appData.auditLogs || [])],
          updatedAt: now,
        });
      }

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: `Eliminación Individual de Archivo (${docItem.title})`,
        outcome: "WARNING",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${targetMemberLabel} - ${docItem.title}`,
        details: `El asesor eliminó el archivo "${
          docItem.fileName || docItem.title
        }" y restableció el requisito a pendiente.`,
      });

      setFeedback(`Archivo de "${docItem.title}" eliminado correctamente.`);
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo eliminar el archivo seleccionado.");
    } finally {
      setDeletingDocKey(null);
      setConfirmingDeleteDocKey(null);
    }
  };

  const handleDeleteDeliverable = async (delivItem: OfficialDeliverableItem) => {
    if (!appData || !profile) return;

    try {
      if (delivItem.storagePath) {
        try {
          await deleteObject(ref(storage, delivItem.storagePath));
        } catch {}
      }

      const currentDelivs = Array.isArray(appData.officialDeliverables)
        ? appData.officialDeliverables
        : [];
      const updatedDelivs = currentDelivs.filter((d) => d.id !== delivItem.id);

      const cleanActor = formatDisplayName(profile.fullName);
      const audit = buildAuditLogEntry(
        `Eliminación de Entregable Oficial: ${delivItem.label}`,
        `Entregable eliminado por ${cleanActor}.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        officialDeliverables: updatedDelivs,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      setFeedback(`Entregable "${delivItem.label}" eliminado correctamente.`);
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo eliminar el entregable.");
    }
  };

  const handleUploadDeliverable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appData || !profile || !delivFile || !delivLabel.trim()) return;

    setUploadingDeliv(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const safeName = delivFile.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      // Ruta aislada /deliverables/{appId}/... solo editable por staff en storage.rules (F-16)
      const storagePath = `deliverables/${appData.id}/deliverable_${Date.now()}_${safeName}`;
      const fileRef = ref(storage, storagePath);

      await uploadBytes(fileRef, delivFile);
      const fileUrl = await getDownloadURL(fileRef);

      const cleanActor = formatDisplayName(profile.fullName);
      const primaryClientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      let resolvedApplicantName: string | undefined;
      if (delivApplicantId === "primary") {
        resolvedApplicantName = primaryClientName;
      } else if (delivApplicantId !== "all") {
        const foundCo = (appData.coApplicants || []).find(
          (c) => c.id === delivApplicantId
        );
        if (foundCo) {
          resolvedApplicantName = formatDisplayName(foundCo.fullName);
        }
      }

      const newDeliv: OfficialDeliverableItem = {
        id: `deliv_${Date.now()}`,
        label: delivLabel.trim(),
        ...(resolvedApplicantName
          ? {
              applicantId: delivApplicantId,
              applicantName: resolvedApplicantName,
            }
          : {}),
        fileName: delivFile.name,
        fileUrl,
        storagePath,
        uploadedBy: cleanActor,
        uploadedAt: new Date().toISOString(),
      };

      const updatedDeliverables = [
        newDeliv,
        ...(Array.isArray(appData.officialDeliverables)
          ? appData.officialDeliverables
          : []),
      ];

      const nextMetrics = calculateApplicationMetrics({
        ...appData,
        officialDeliverables: updatedDeliverables,
      });

      const audit = buildAuditLogEntry(
        `Emisión de Entregable Oficial: ${newDeliv.label}${
          resolvedApplicantName ? ` (${resolvedApplicantName})` : ""
        }`,
        `Archivo oficial emitido: ${newDeliv.fileName}.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        officialDeliverables: updatedDeliverables,
        progressPercentage: nextMetrics.progressPercentage,
        currentStep: nextMetrics.currentStep,
        status: nextMetrics.autoStatus,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: `Emisión de Entregable Oficial (${newDeliv.label})`,
        outcome: "SUCCESS",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${resolvedApplicantName || primaryClientName} (${
          appData.destination
        })`,
        details: `Entregable "${newDeliv.label}" puesto a disposición del cliente.`,
      });

      await sendInternalNotification(
        appData.id,
        `Nuevo Entregable Oficial: ${newDeliv.label}`,
        `Tu especialista ha emitido "${newDeliv.label}"${
          resolvedApplicantName ? ` para ${resolvedApplicantName}` : ""
        }. Ya puedes descargarlo desde tu portal.`,
        "/dashboard"
      );

      if (appData.clientEmail) {
        await sendTransactionalEmail({
          to: appData.clientEmail,
          subject: `📄 Documento Oficial Emitido: ${newDeliv.label}`,
          clientName: primaryClientName,
          title: `Entregable Listo: ${newDeliv.label}`,
          message: `Tu especialista legal (${cleanActor}) ha emitido tu documento oficial "${
            newDeliv.label
          }"${
            resolvedApplicantName
              ? ` correspondiente a ${resolvedApplicantName}`
              : ""
          } (${newDeliv.fileName}). Ya se encuentra disponible para descarga en tu portal privado.`,
          ctaLabel: "Descargar mi Entregable Oficial",
          ctaUrl: "/dashboard",
          actorEmail: profile.email,
          actorName: cleanActor,
          actorRole: profile.role,
        });
      }

      setDelivLabel("");
      setDelivApplicantId("all");
      setDelivFile(null);
      setFeedback(`¡Entregable "${newDeliv.label}" emitido y notificado!`);
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo subir el entregable oficial.");
    } finally {
      setUploadingDeliv(false);
    }
  };

  const handleScheduleMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appData || !profile || !meetTitle.trim() || !meetDateTime) return;

    setSavingMeet(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const newMeet: ScheduledMeetingItem = {
        id: `meet_${Date.now()}`,
        title: meetTitle.trim(),
        dateTime: meetDateTime,
        meetUrl: meetUrl.trim() || "https://meet.google.com/",
        advisorName: cleanActor,
        notes: meetNotes.trim(),
        completed: false,
        createdAt: new Date().toISOString(),
      };

      const updatedMeetings = [
        newMeet,
        ...(Array.isArray(appData.meetings) ? appData.meetings : []),
      ];

      const audit = buildAuditLogEntry(
        `Sesión 1-a-1 Programada: ${newMeet.title}`,
        `Fecha: ${new Date(newMeet.dateTime).toLocaleString("es-CO")}.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        meetings: updatedMeetings,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "CASE_TRACEABILITY",
        eventType: "Programación de Simulacro 1-a-1 (Google Meet)",
        outcome: "SUCCESS",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: `Sesión "${newMeet.title}" agendada para ${new Date(
          newMeet.dateTime
        ).toLocaleString("es-CO")}.`,
      });

      await sendInternalNotification(
        appData.id,
        `Sesión Agendada: ${newMeet.title}`,
        `Tienes una sesión 1-a-1 el ${new Date(
          newMeet.dateTime
        ).toLocaleString("es-CO")}. Puedes descargar el archivo .ics en tu Sala Consular.`,
        "/dashboard/sala-entrenamiento"
      );

      if (appData.clientEmail) {
        const gcalUrl = getGoogleCalendarUrl(newMeet, clientName);
        await sendTransactionalEmail({
          to: appData.clientEmail,
          subject: `📅 Confirmación de Sesión Consular 1-a-1: ${newMeet.title}`,
          clientName,
          title: `Sesión Programada: ${newMeet.title}`,
          message: `Tu especialista (${cleanActor}) ha agendado tu sesión para el ${new Date(
            newMeet.dateTime
          ).toLocaleString("es-CO", {
            dateStyle: "full",
            timeStyle: "short",
          })}. Videollamada Google Meet: ${
            newMeet.meetUrl
          }. También puedes descargar el archivo .ics para Apple Calendar / Outlook desde tu Sala Consular.`,
          ctaLabel: "📅 Añadir a mi Google Calendar",
          ctaUrl: gcalUrl,
          actorEmail: profile.email,
          actorName: cleanActor,
          actorRole: profile.role,
        });
      }

      setMeetTitle("");
      setMeetDateTime("");
      setMeetUrl("");
      setMeetNotes("");
      setFeedback("Sesión Google Meet programada y notificada.");
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo programar la sesión.");
    } finally {
      setSavingMeet(false);
    }
  };

  const handleToggleMeetingCompleted = async (meetingId: string) => {
    if (!appData || !profile) return;
    const currentMeetings = Array.isArray(appData.meetings)
      ? appData.meetings
      : [];
    const updatedMeetings = currentMeetings.map((m) =>
      m.id === meetingId ? { ...m, completed: !m.completed } : m
    );
    const nextMetrics = calculateApplicationMetrics({
      ...appData,
      meetings: updatedMeetings,
    });

    await updateDoc(doc(db, "applications", appData.id), {
      meetings: updatedMeetings,
      progressPercentage: nextMetrics.progressPercentage,
      currentStep: nextMetrics.currentStep,
      updatedAt: new Date().toISOString(),
    });
    await fetchCaseDetails();
  };

  const handleDeleteMeeting = async (meetingId: string) => {
    if (!appData || !profile) return;
    const currentMeetings = Array.isArray(appData.meetings)
      ? appData.meetings
      : [];
    const updatedMeetings = currentMeetings.filter((m) => m.id !== meetingId);

    await updateDoc(doc(db, "applications", appData.id), {
      meetings: updatedMeetings,
      updatedAt: new Date().toISOString(),
    });
    setFeedback("Sesión eliminada del calendario del expediente.");
    await fetchCaseDetails();
  };

  /**
   * Purga Criptográfica Zero-Trust Final (Cumplimiento Ley 1581 — F-06):
   * - Borra archivos de Storage del titular, acompañantes y entregables oficiales.
   * - Destruye todos los documentos de la subcolección private_pii/* (vault y co_*).
   * - Anonimiza campos PII en formData del titular y de cada acompañante.
   */
  const handleZeroTrustPurgeVault = async () => {
    if (!appData || !profile) return;
    const confirmed = window.confirm(
      "¿Ejecutar Purga Criptográfica Zero-Trust Final (Ley 1581)? Se eliminarán definitivamente:\n• Todos los documentos y entregables en Storage (titular y acompañantes).\n• Toda la subcolección private_pii/* (cédulas, pasaportes, ingresos y teléfonos).\n• Los datos sensibles del formulario."
    );
    if (!confirmed) return;

    setPurgingVault(true);
    setFeedback("");
    setErrorMsg("");

    try {
      // 1. Eliminar soportes del titular en Storage
      const rawDocs = Array.isArray(appData.documents)
        ? appData.documents
        : [];
      for (const d of rawDocs) {
        if (d.storagePath) {
          try {
            await deleteObject(ref(storage, d.storagePath));
          } catch {}
        }
      }

      const purgedDocs: VaultDocumentItem[] = rawDocs.map((d) => ({
        ...d,
        fileUrl: "",
        storagePath: "",
        fileName: "PURGADO (ZERO-TRUST)",
      }));

      // 2. Eliminar soportes de todos los acompañantes en Storage
      const rawCos = Array.isArray(appData.coApplicants)
        ? appData.coApplicants
        : [];
      for (const co of rawCos) {
        for (const d of co.documents || []) {
          if (d.storagePath) {
            try {
              await deleteObject(ref(storage, d.storagePath));
            } catch {}
          }
        }
      }

      const purgedCos: CoApplicantItem[] = rawCos.map((co) => ({
        ...co,
        formData: buildPurgedFormData(co.formData),
        documents: (co.documents || []).map((d) => ({
          ...d,
          fileUrl: "",
          storagePath: "",
          fileName: "PURGADO (ZERO-TRUST)",
        })),
      }));

      // 3. Eliminar archivos de entregables oficiales en Storage
      const rawDeliverables = Array.isArray(appData.officialDeliverables)
        ? appData.officialDeliverables
        : [];
      for (const deliv of rawDeliverables) {
        if (deliv.storagePath) {
          try {
            await deleteObject(ref(storage, deliv.storagePath));
          } catch {}
        }
      }

      // 4. Destruir completamente la subcolección aislada private_pii/* (vault + co_*)
      let deletedPiiDocsCount = 0;
      try {
        const piiSnap = await getDocs(
          collection(db, "applications", appData.id, "private_pii")
        );
        await Promise.all(
          piiSnap.docs.map(async (piiDoc) => {
            await deleteDoc(piiDoc.ref);
            deletedPiiDocsCount += 1;
          })
        );
      } catch {}

      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const audit = buildAuditLogEntry(
        "Ejecución de Purga Definitiva Zero-Trust (Ley 1581)",
        `Storage purgado (soportes + ${rawDeliverables.length} entregables), ${deletedPiiDocsCount} registro(s) de private_pii eliminados y formularios anonimizados${
          rawCos.length > 0 ? " (incluyendo grupo familiar)" : ""
        }.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        formData: buildPurgedFormData(appData.formData),
        documents: purgedDocs,
        officialDeliverables: [],
        ...(purgedCos.length > 0 ? { coApplicants: purgedCos } : {}),
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: "Purga Criptográfica Definitiva (Zero-Trust Ley 1581)",
        outcome: "CRITICAL",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: `Destrucción permanente completada: archivos de Storage, ${deletedPiiDocsCount} registros private_pii/* y campos PII del formulario.`,
      });

      setUnmaskedPiiMap({});
      setPiiRevealed(false);
      setFeedback(
        "Purga Criptográfica Zero-Trust completada (Storage + private_pii/* + formularios) y registrada en el SIEM."
      );
      await fetchCaseDetails();
    } catch {
      setErrorMsg("Error al ejecutar la purga documental.");
    } finally {
      setPurgingVault(false);
    }
  };

  if (!isStaff) {
    return (
      <div className="rounded-2xl bg-brand-red/10 p-8 text-center">
        <ShieldAlert className="h-10 w-10 text-brand-red mx-auto" />
        <p className="font-display text-lg font-bold mt-2">
          Acceso Restringido al Equipo Legal
        </p>
      </div>
    );
  }

  if (loadingCase || !appData) {
    return <DashboardContentSkeleton />;
  }

  const clientName = formatDisplayName(
    appData.formData?.fullName || appData.clientName || "Cliente"
  );
  const coApplicants: CoApplicantItem[] = Array.isArray(appData.coApplicants)
    ? appData.coApplicants
    : [];
  const isGroupApplication = coApplicants.length > 0;

  const activeCoApplicant =
    selectedApplicantId === "primary"
      ? null
      : coApplicants.find((c) => c.id === selectedApplicantId) || null;

  const activeApplicantName = activeCoApplicant
    ? formatDisplayName(activeCoApplicant.fullName)
    : clientName;

  const activeFd = activeCoApplicant
    ? activeCoApplicant.formData || {}
    : appData.formData || {};

  const activeUnmaskedPii = unmaskedPiiMap[selectedApplicantId];

  const primaryDocsList: VaultDocumentItem[] =
    Array.isArray(appData.documents) && appData.documents.length > 0
      ? appData.documents
      : getDefaultDocumentsByDestination(appData.destination);

  const getCoDocs = (co: CoApplicantItem): VaultDocumentItem[] =>
    Array.isArray(co.documents) && co.documents.length > 0
      ? co.documents
      : getDefaultDocumentsForApplicant(appData.destination, co.isMinor);

  const docsList: VaultDocumentItem[] = activeCoApplicant
    ? getCoDocs(activeCoApplicant)
    : primaryDocsList;

  const pendingReviewDocsCount =
    primaryDocsList.filter((d) => d.status === "uploaded").length +
    coApplicants.reduce(
      (acc, co) =>
        acc + getCoDocs(co).filter((d) => d.status === "uploaded").length,
      0
    );

  const officialDeliverablesList: OfficialDeliverableItem[] = Array.isArray(
    appData.officialDeliverables
  )
    ? appData.officialDeliverables
    : [];

  const caseAuditLogs = Array.isArray(appData.auditLogs)
    ? appData.auditLogs
    : [];

  const isCaseConcluded =
    appData.status === "approved" || appData.status === "rejected";

  const scheduledMeetings = Array.isArray(appData.meetings)
    ? appData.meetings
    : [];

  const isRescheduleOnly = isRescheduleOnlyPlan(appData.planTier);
  const showRescheduleControl = hasRescheduleFeature(appData);

  const availableAddOnsForCase = (
    Object.values(ADDON_CATALOG) as (typeof ADDON_CATALOG)[AddOnType][]
  ).filter((item) => {
    if (!item.allowedDestinations.includes(appData.destination)) return false;
    if (draftPlan === "Adelanto de Cita" && item.id === "adelanto_cita") {
      return false;
    }
    return true;
  });

  const currentTab: CaseWorkspaceTab =
    activeTab || (isRescheduleOnly ? "radar" : "expediente");

  const workspaceTabs: {
    id: CaseWorkspaceTab;
    label: string;
    icon: typeof FolderLock;
    badge?: number | string;
    highlightBadge?: boolean;
  }[] = [
    ...(!isRescheduleOnly
      ? [
          {
            id: "expediente" as CaseWorkspaceTab,
            label: "Expediente & Bóveda",
            icon: FolderLock,
            badge:
              pendingReviewDocsCount > 0 ? pendingReviewDocsCount : undefined,
            highlightBadge: pendingReviewDocsCount > 0,
          },
        ]
      : []),
    ...(showRescheduleControl
      ? [
          {
            id: "radar" as CaseWorkspaceTab,
            label: "Radar de Cita",
            icon: CalendarClock,
          },
        ]
      : []),
    {
      id: "entregables",
      label: "Entregables & Sesiones",
      icon: FileCheck2,
      badge: officialDeliverablesList.length + scheduledMeetings.length,
    },
    {
      id: "notas",
      label: "Notas de Equipo",
      icon: MessageSquare,
      badge: internalNotes.length,
    },
    {
      id: "plan_auditoria",
      label: isAdmin ? "Plan, Grupo & Auditoría" : "Auditoría",
      icon: isAdmin ? SlidersHorizontal : History,
      badge: hasPendingServiceChanges ? "!" : caseAuditLogs.length,
      highlightBadge: hasPendingServiceChanges,
    },
  ];

  const activePreviewUrl =
    previewVaultDoc?.fileUrl || previewDeliverable?.fileUrl || "";
  const activePreviewFileName =
    previewVaultDoc?.fileName || previewDeliverable?.fileName || "";
  const activePreviewTitle =
    previewVaultDoc?.title || previewDeliverable?.label || "";
  const activePreviewIsImage = isImagePreviewFile(
    activePreviewFileName,
    activePreviewUrl
  );

  return (
    <div className="space-y-6 font-sans">
      {/* CABECERA COMPACTA EN 2 NIVELES (SIEMPRE ALINEADA) */}
      <div className="rounded-3xl bg-brand-charcoal text-white p-6 sm:p-7 border border-white/10 shadow-lg">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
          {/* Izquierda: Regresar + Nombre + Correo + Fila uniforme de badges */}
          <div className="space-y-2.5 min-w-0">
            <button
              type="button"
              onClick={() => router.push("/dashboard/admin?tab=gobernanza")}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-white/70 hover:text-brand-red transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Volver al Monitor de Operaciones</span>
            </button>

            <div className="space-y-1">
              <h2 className="font-display text-2xl sm:text-3xl font-bold leading-tight">
                {clientName}
              </h2>
              <p className="text-xs text-white/70 flex items-center gap-2">
                <Mail className="h-3.5 w-3.5 text-brand-red shrink-0" />
                <span className="truncate">{appData.clientEmail}</span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className="rounded-full bg-brand-red px-3 py-1 font-mono text-[10px] font-bold uppercase">
                {appData.destination === "JAPAN"
                  ? "🇯🇵 Japón MOFA"
                  : "🇺🇸 EE. UU. B1/B2"}
              </span>
              <span className="rounded-full bg-white/10 border border-white/10 px-3 py-1 font-mono text-[10px] font-bold uppercase">
                Plan {appData.planTier}
              </span>
              {isGroupApplication && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 border border-white/20 px-3 py-1 font-mono text-[10px] font-bold uppercase text-white">
                  <Users className="h-3 w-3 text-brand-red shrink-0" />
                  <span>Grupo ({coApplicants.length + 1} integrantes)</span>
                </span>
              )}
              {currentAddOns.map((addon) => (
                <span
                  key={addon}
                  className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 border border-emerald-400/30 px-3 py-1 font-mono text-[10px] font-bold uppercase text-emerald-300"
                >
                  {renderAddOnIcon(addon, "h-3 w-3 shrink-0")}
                  <span>{getAddOnLabel(addon)}</span>
                </span>
              ))}
            </div>
          </div>

          {/* Derecha: 2 niveles ordenados (Asesor arriba, Dictamen lado a lado abajo) */}
          <div className="flex flex-col sm:items-end gap-2.5 shrink-0">
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <UserCheck className="h-4 w-4 text-brand-red shrink-0" />
              <select
                aria-label="Asignar especialista legal"
                value={appData.assignedAdvisorId || ""}
                onChange={(e) => handleAssignAdvisor(e.target.value)}
                className="h-10 w-full sm:w-auto min-w-[215px] rounded-full bg-white/10 border border-white/15 px-4 text-xs font-bold text-white focus:outline-none focus:border-brand-red cursor-pointer"
              >
                <option value="" className="text-brand-charcoal">
                  ⚠️ Sin Asesor (En Bolsa)
                </option>
                {staffList.map((s) => (
                  <option
                    key={s.uid}
                    value={s.uid}
                    className="text-brand-charcoal"
                  >
                    {formatDisplayName(s.fullName)} ({s.role.toUpperCase()})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => handleUpdateFinalConsularStatus("approved")}
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-bold text-white whitespace-nowrap transition-all cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>Visa Aprobada</span>
              </button>

              <button
                type="button"
                onClick={() => handleUpdateFinalConsularStatus("rejected")}
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-full bg-brand-red hover:bg-brand-red/90 px-4 py-2 text-xs font-bold text-white whitespace-nowrap transition-all cursor-pointer"
              >
                <XCircle className="h-3.5 w-3.5 shrink-0" />
                <span>Rechazada</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* BARRA DE TABS DEL WORKSPACE (ADMIN / ADVISOR) */}
      <nav
        aria-label="Secciones del expediente"
        className="rounded-2xl bg-brand-white border border-brand-charcoal/10 p-1.5 shadow-2xs flex items-center gap-1.5 overflow-x-auto"
      >
        {workspaceTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = currentTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 ${
                isActive
                  ? "bg-brand-charcoal text-white shadow-sm"
                  : "text-brand-charcoal/70 hover:text-brand-charcoal hover:bg-brand-platinum/60"
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  isActive ? "text-brand-red" : "text-brand-charcoal/55"
                }`}
              />
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${
                    tab.highlightBadge
                      ? "bg-brand-red text-white"
                      : isActive
                      ? "bg-white/15 text-white"
                      : "bg-brand-platinum text-brand-charcoal/75"
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {feedback && (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-4 text-xs font-semibold text-emerald-800">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{feedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback("")}
            className="p-1 cursor-pointer"
            aria-label="Cerrar mensaje"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-brand-red/10 border border-brand-red/30 p-4 text-xs font-semibold text-brand-red">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg("")}
            className="p-1 cursor-pointer"
            aria-label="Cerrar error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* =================================================================
          TAB 1: EXPEDIENTE & BÓVEDA (SELECTOR GRUPO + PII + FORMULARIO + BÓVEDA)
         ================================================================= */}
      {currentTab === "expediente" && !isRescheduleOnly && (
        <div className="space-y-6">
          {/* SELECTOR DE INTEGRANTE DEL GRUPO (SOLO SI HAY ACOMPAÑANTES) */}
          {isGroupApplication && (
            <div className="rounded-2xl bg-brand-white border border-brand-charcoal/10 p-4 shadow-2xs space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-brand-charcoal">
                  <Users className="h-4 w-4 text-brand-red" />
                  <span>
                    Revisando expediente de integrante ({coApplicants.length + 1}{" "}
                    en el grupo):
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {(() => {
                  const primaryPending = primaryDocsList.filter(
                    (d) => d.status === "uploaded"
                  ).length;
                  const isSelected = selectedApplicantId === "primary";
                  return (
                    <button
                      type="button"
                      onClick={() => handleSelectApplicantInWorkspace("primary")}
                      className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 border ${
                        isSelected
                          ? "bg-brand-charcoal text-white border-brand-charcoal shadow-xs"
                          : "bg-brand-platinum/40 text-brand-charcoal/80 border-brand-charcoal/10 hover:border-brand-red"
                      }`}
                    >
                      <span>{clientName}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          primaryPending > 0
                            ? "bg-brand-red text-white"
                            : isSelected
                            ? "bg-white/15 text-white"
                            : "bg-brand-white text-brand-charcoal/70"
                        }`}
                      >
                        Titular
                        {primaryPending > 0
                          ? ` • ${primaryPending} por revisar`
                          : ""}
                      </span>
                    </button>
                  );
                })()}

                {coApplicants.map((co) => {
                  const isSelected = selectedApplicantId === co.id;
                  const coPending = getCoDocs(co).filter(
                    (d) => d.status === "uploaded"
                  ).length;
                  return (
                    <button
                      key={co.id}
                      type="button"
                      onClick={() => handleSelectApplicantInWorkspace(co.id)}
                      className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 border ${
                        isSelected
                          ? "bg-brand-charcoal text-white border-brand-charcoal shadow-xs"
                          : "bg-brand-platinum/40 text-brand-charcoal/80 border-brand-charcoal/10 hover:border-brand-red"
                      }`}
                    >
                      <span>{formatDisplayName(co.fullName)}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          coPending > 0
                            ? "bg-brand-red text-white"
                            : isSelected
                            ? "bg-white/15 text-white"
                            : "bg-brand-white text-brand-charcoal/70"
                        }`}
                      >
                        {co.relationship}
                        {co.isMinor ? " (Menor)" : ""}
                        {coPending > 0 ? ` • ${coPending} por revisar` : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* CONTROL DE ENMASCARAMIENTO PII */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl bg-brand-charcoal text-white border border-white/10 p-4 sm:px-6 shadow-xs">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-red/20 text-brand-red shrink-0">
                <Lock className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs font-bold text-white">
                  Aislamiento Criptográfico PII — {activeApplicantName}
                </p>
                <p className="text-[11px] text-white/65">
                  Cédula, Pasaporte e Ingresos están protegidos bajo estricto
                  control de acceso y bitácora en el SIEM.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleToggleRevealPii}
              className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-bold transition-all shrink-0 cursor-pointer ${
                piiRevealed
                  ? "bg-amber-500 text-brand-charcoal"
                  : "bg-white/10 hover:bg-brand-red text-white border border-white/15"
              }`}
            >
              {piiRevealed ? (
                <>
                  <EyeOff className="h-4 w-4" />
                  <span>Ocultar Datos PII</span>
                </>
              ) : (
                <>
                  <Eye className="h-4 w-4" />
                  <span>Revelar Datos Sensibles</span>
                </>
              )}
            </button>
          </div>

          {/* RESPUESTAS DEL FORMULARIO INTELIGENTE */}
          <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-platinum pb-4">
              <div className="flex items-center gap-2.5">
                <FileText className="h-5 w-5 text-brand-red" />
                <h3 className="font-display text-lg font-bold text-brand-charcoal">
                  Formulario Inteligente — {activeApplicantName} (
                  {appData.destination === "JAPAN" ? "Japón MOFA" : "DS-160"})
                </h3>
              </div>
              <span className="font-mono text-[11px] font-bold text-brand-charcoal/65">
                {piiRevealed
                  ? "🔓 BÓVEDA PII DESBLOQUEADA"
                  : "🔒 BÓVEDA PII SELLADA"}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
                <span className="text-[10px] font-mono font-bold uppercase text-brand-red block">
                  {activeCoApplicant?.isMinor
                    ? "T.I. / NUIP (PII)"
                    : "CÉDULA / DNI (PII)"}
                </span>
                <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                  {piiRevealed
                    ? activeUnmaskedPii?.nationalId ||
                      activeFd.nationalId ||
                      "Pendiente"
                    : maskSensitiveValue(activeFd.nationalId)}
                </p>
              </div>

              <div className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
                <span className="text-[10px] font-mono font-bold uppercase text-brand-red block">
                  PASAPORTE (PII)
                </span>
                <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                  {piiRevealed
                    ? activeUnmaskedPii?.passportNumber ||
                      activeFd.passportNumber ||
                      "Pendiente"
                    : maskSensitiveValue(activeFd.passportNumber)}
                </p>
              </div>

              <div className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
                <span className="text-[10px] font-mono font-bold uppercase text-brand-red block">
                  INGRESOS MENSUALES (PII)
                </span>
                <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                  {piiRevealed
                    ? activeUnmaskedPii?.monthlyIncomeCop ||
                      activeFd.monthlyIncomeCop ||
                      "Pendiente"
                    : maskSensitiveValue(activeFd.monthlyIncomeCop)}
                </p>
              </div>

              <div className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
                <span className="text-[10px] font-mono font-bold uppercase text-brand-red block">
                  TELÉFONO MÓVIL (PII)
                </span>
                <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                  {piiRevealed
                    ? activeUnmaskedPii?.mobilePhone ||
                      activeFd.mobilePhone ||
                      "Pendiente"
                    : maskSensitiveValue(activeFd.mobilePhone)}
                </p>
              </div>

              <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
                <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                  Fecha Llegada & Duración
                </span>
                <p className="font-bold text-brand-charcoal mt-1">
                  {activeFd.intendedArrivalDate || "---"} (
                  {activeFd.intendedStayDuration || "---"})
                </p>
              </div>

              <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
                <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                  Ciudades Destino
                </span>
                <p className="font-bold text-brand-charcoal mt-1">
                  {activeFd.destinationCities || "Pendiente"}
                </p>
              </div>

              <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
                <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                  {activeCoApplicant?.isMinor
                    ? "Institución / Grado"
                    : "Empresa y Cargo"}
                </span>
                <p className="font-bold text-brand-charcoal mt-1">
                  {activeFd.employerOrBusinessName || "---"} •{" "}
                  {activeFd.jobTitle || "---"}
                </p>
              </div>

              <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
                <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                  Rechazos Previos / Viajes
                </span>
                <p className="font-bold text-brand-charcoal mt-1">
                  Rechazos: {activeFd.previousVisaRefusal || "No"} •{" "}
                  {activeFd.internationalTravelHistory || "Sin viajes"}
                </p>
              </div>
            </div>
          </section>

          {/* BÓVEDA DOCUMENTAL DEL INTEGRANTE SELECCIONADO */}
          <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-brand-platinum pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                  <FolderLock className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-brand-charcoal">
                    Bóveda Documental — {activeApplicantName} ({docsList.length}{" "}
                    requisitos)
                  </h3>
                  <p className="text-xs text-brand-charcoal/70">
                    Revisa, previsualiza, descarga o emite dictamen sobre los
                    soportes subidos para este integrante.
                  </p>
                </div>
              </div>

              {isAdmin && isCaseConcluded && (
                <button
                  type="button"
                  onClick={handleZeroTrustPurgeVault}
                  disabled={purgingVault}
                  className="inline-flex items-center gap-2 rounded-full border border-brand-red/40 bg-brand-red/10 hover:bg-brand-red hover:text-white px-4 py-2 text-xs font-bold text-brand-red transition-all cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>
                    {purgingVault
                      ? "Purgando PII y Storage..."
                      : "Purga Post-Trámite (Zero-Trust)"}
                  </span>
                </button>
              )}
            </div>

            <div className="divide-y divide-brand-platinum border border-brand-charcoal/10 rounded-2xl overflow-hidden">
              {docsList.map((docItem) => {
                const docKey = `${selectedApplicantId}_${docItem.id}`;
                const hasUploadedFile = Boolean(docItem.fileUrl);
                const isVerified = docItem.status === "verified";
                const isRejected = docItem.status === "rejected";
                const isThisDocReviewing = reviewingDocKey === docKey;
                const isThisDocDeleting = deletingDocKey === docKey;
                const isConfirmingDelete = confirmingDeleteDocKey === docKey;

                const statusBadge =
                  docItem.status === "verified"
                    ? {
                        text: "Verificado",
                        cls: "bg-emerald-500/15 text-emerald-800 border-emerald-500/30",
                      }
                    : docItem.status === "uploaded"
                    ? {
                        text: "Listo para Revisión",
                        cls: "bg-amber-500/15 text-amber-900 border-amber-500/30",
                      }
                    : docItem.status === "rejected"
                    ? {
                        text: "Ajuste Solicitado",
                        cls: "bg-brand-red/15 text-brand-red border-brand-red/30",
                      }
                    : {
                        text: "Esperando al Cliente",
                        cls: "bg-brand-platinum text-brand-charcoal/65 border-brand-charcoal/10",
                      };

                return (
                  <div
                    key={docKey}
                    className="p-5 bg-brand-white hover:bg-brand-platinum/20 transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="space-y-1 max-w-xl">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="font-display text-sm font-bold text-brand-charcoal">
                          {docItem.title}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${statusBadge.cls}`}
                        >
                          {statusBadge.text}
                        </span>
                      </div>
                      <p className="text-xs text-brand-charcoal/65">
                        {docItem.description}
                      </p>

                      {hasUploadedFile && (
                        <div className="pt-2 flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setPreviewVaultDoc(docItem)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-brand-platinum/70 hover:bg-brand-charcoal hover:text-white px-3.5 py-2 text-xs font-bold text-brand-charcoal transition-colors cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5 text-brand-red" />
                            <span>Previsualizar</span>
                          </button>

                          <a
                            href={docItem.fileUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            download
                            className="inline-flex items-center gap-1.5 rounded-xl bg-brand-charcoal text-white hover:bg-brand-red px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Descargar Archivo</span>
                          </a>

                          {!isVerified && (
                            <button
                              type="button"
                              disabled={isThisDocDeleting}
                              onClick={() => {
                                if (!isConfirmingDelete) {
                                  setConfirmingDeleteDocKey(docKey);
                                  setTimeout(
                                    () => setConfirmingDeleteDocKey(null),
                                    4000
                                  );
                                } else {
                                  handleDeleteSingleDocument(docItem);
                                }
                              }}
                              className={`inline-flex items-center gap-1 text-[11px] font-semibold transition-all cursor-pointer ml-auto ${
                                isConfirmingDelete
                                  ? "bg-brand-red text-white px-2.5 py-1 rounded-lg animate-pulse"
                                  : "text-brand-charcoal/55 hover:text-brand-red"
                              }`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>
                                {isThisDocDeleting
                                  ? "Eliminando..."
                                  : isConfirmingDelete
                                  ? "¿Confirmar?"
                                  : "Eliminar archivo"}
                              </span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {hasUploadedFile ? (
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
                        {isVerified ? (
                          <button
                            type="button"
                            disabled={isThisDocDeleting}
                            onClick={() => {
                              if (!isConfirmingDelete) {
                                setConfirmingDeleteDocKey(docKey);
                                setTimeout(
                                  () => setConfirmingDeleteDocKey(null),
                                  4000
                                );
                              } else {
                                handleDeleteSingleDocument(docItem);
                              }
                            }}
                            title={
                              isConfirmingDelete
                                ? "Haz clic de nuevo para confirmar"
                                : "Eliminar archivo aprobado"
                            }
                            className={`flex h-10 items-center justify-center rounded-xl border transition-all cursor-pointer px-3.5 ${
                              isConfirmingDelete
                                ? "bg-brand-red text-white border-brand-red animate-pulse text-xs font-bold gap-1.5"
                                : "border-brand-charcoal/15 bg-brand-platinum/50 hover:bg-brand-red hover:text-white hover:border-brand-red text-brand-charcoal/70"
                            }`}
                          >
                            <Trash2 className="h-4 w-4 shrink-0" />
                            {isConfirmingDelete && <span>¿Eliminar?</span>}
                          </button>
                        ) : (
                          <>
                            <input
                              type="text"
                              disabled={isRejected || isThisDocReviewing}
                              value={docFeedbackMap[docKey] || ""}
                              onChange={(e) =>
                                setDocFeedbackMap((prev) => ({
                                  ...prev,
                                  [docKey]: e.target.value,
                                }))
                              }
                              placeholder={
                                isRejected
                                  ? "Ajuste ya solicitado (esperando al cliente)"
                                  : "Observación (si pides ajuste)..."
                              }
                              className={`h-10 sm:w-56 rounded-xl border px-3 text-xs focus:outline-none ${
                                isRejected
                                  ? "bg-brand-platinum border-brand-charcoal/10 text-brand-charcoal/50 cursor-not-allowed"
                                  : "bg-brand-platinum/50 border-brand-charcoal/15 text-brand-charcoal focus:bg-white focus:border-brand-red"
                              }`}
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isRejected || isThisDocReviewing}
                                onClick={() =>
                                  handleReviewDocument(docItem, "verified")
                                }
                                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold text-white transition-all ${
                                  isRejected
                                    ? "bg-brand-charcoal/30 cursor-not-allowed"
                                    : "bg-brand-charcoal hover:bg-emerald-600 cursor-pointer"
                                }`}
                              >
                                {isThisDocReviewing &&
                                reviewActionType === "verified" ? (
                                  <>
                                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                                    <span>Aprobando...</span>
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>Aprobar</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={isRejected || isThisDocReviewing}
                                onClick={() =>
                                  handleReviewDocument(docItem, "rejected")
                                }
                                className={`inline-flex items-center gap-1.5 rounded-xl border px-4 py-2.5 text-xs font-bold transition-all ${
                                  isRejected
                                    ? "border-brand-red/20 bg-brand-red/5 text-brand-red/40 cursor-not-allowed"
                                    : "border-brand-red/30 bg-brand-red/10 hover:bg-brand-red hover:text-white text-brand-red cursor-pointer"
                                }`}
                              >
                                {isThisDocReviewing &&
                                reviewActionType === "rejected" ? (
                                  <>
                                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-brand-red border-t-transparent" />
                                    <span>Enviando...</span>
                                  </>
                                ) : (
                                  <>
                                    <XCircle className="h-3.5 w-3.5" />
                                    <span>Ajuste</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 text-xs text-brand-charcoal/50 font-medium shrink-0">
                        <Clock className="h-3.5 w-3.5" />
                        <span>Sin archivo cargado por el titular</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* =================================================================
          TAB 2: RADAR DE CITA (SOLO ADELANTO O ADD-ON ADELANTO DE CITA)
         ================================================================= */}
      {currentTab === "radar" && showRescheduleControl && (
        <section className="rounded-3xl bg-brand-white border-2 border-brand-red/25 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-brand-platinum pb-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-red text-white">
                <CalendarClock className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-brand-charcoal">
                  Panel de Control — Monitoreo de Adelanto de Cita
                </h3>
                <p className="text-xs text-brand-charcoal/70">
                  Controla el radar de 3 etapas y la tarjeta &ldquo;Antes vs.
                  Después&rdquo; que ve el cliente en tiempo real.
                </p>
              </div>
            </div>
          </div>

          {appData.rescheduleTracking?.clientAvailabilityNotes && (
            <div className="rounded-2xl bg-brand-charcoal text-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="space-y-0.5">
                <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-brand-red block">
                  DISPONIBILIDAD REPORTADA POR EL CLIENTE
                </span>
                <p className="text-xs text-white/90">
                  &ldquo;{appData.rescheduleTracking.clientAvailabilityNotes}
                  &rdquo;
                </p>
              </div>
            </div>
          )}

          <form onSubmit={handleSaveRescheduleTracking} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-brand-charcoal">
                  Etapa del Radar
                </label>
                <select
                  value={rescheduleStatus}
                  onChange={(e) =>
                    setRescheduleStatus(e.target.value as RescheduleStatus)
                  }
                  className={inputClass}
                >
                  <option value="validating">1. Validación de Acceso</option>
                  <option value="monitoring">2. Monitoreo Activo</option>
                  <option value="rescheduled">3. Cita Reprogramada</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-brand-charcoal">
                  Cita Original (Antes)
                </label>
                <input
                  type="text"
                  value={originalDate}
                  onChange={(e) => setOriginalDate(e.target.value)}
                  placeholder="Ej. 14 Nov 2027"
                  className={inputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-brand-charcoal">
                  Ventana Objetivo
                </label>
                <input
                  type="text"
                  value={targetWindow}
                  onChange={(e) => setTargetWindow(e.target.value)}
                  placeholder="Ej. Marzo – Mayo 2027"
                  className={inputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-brand-charcoal">
                  Nueva Fecha Confirmada
                </label>
                <input
                  type="text"
                  value={newConfirmedDate}
                  onChange={(e) => setNewConfirmedDate(e.target.value)}
                  placeholder="Ej. 22 Abr 2027"
                  className={inputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-brand-charcoal">
                  Etiqueta de Ahorro
                </label>
                <input
                  type="text"
                  value={monthsSaved}
                  onChange={(e) => setMonthsSaved(e.target.value)}
                  placeholder="Ej. 7 meses adelantados"
                  className={inputClass}
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingReschedule}
                className="inline-flex items-center gap-2 rounded-full bg-brand-red hover:bg-brand-charcoal px-6 py-3 text-xs font-bold text-white disabled:opacity-50 transition-all shadow-sm cursor-pointer"
              >
                <Save className="h-4 w-4" />
                <span>
                  {savingReschedule
                    ? "Guardando radar..."
                    : "Guardar Estado del Radar"}
                </span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* =================================================================
          TAB 3: ENTREGABLES & SESIONES (ENTREGABLES + GOOGLE MEET)
         ================================================================= */}
      {currentTab === "entregables" && (
        <div className="space-y-6">
          {/* ENTREGABLES OFICIALES */}
          <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-6">
            <div className="flex items-center justify-between border-b border-brand-platinum pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-red/10 text-brand-red">
                  <FileCheck2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-brand-charcoal">
                    Entregables Oficiales del Expediente (
                    {officialDeliverablesList.length})
                  </h3>
                  <p className="text-xs text-brand-charcoal/70">
                    Gestiona, previsualiza, descarga o emite nuevos documentos
                    oficiales para el cliente.
                  </p>
                </div>
              </div>
            </div>

            {officialDeliverablesList.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {officialDeliverablesList.map((deliv) => (
                  <div
                    key={deliv.id}
                    className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] font-bold uppercase text-brand-red block">
                          DOCUMENTO OFICIAL • GVC
                        </span>
                        {deliv.applicantName && (
                          <span className="rounded-full bg-brand-charcoal px-2.5 py-0.5 text-[10px] font-bold text-white uppercase shrink-0">
                            {deliv.applicantName}
                          </span>
                        )}
                      </div>
                      <h4 className="font-display text-base font-bold text-brand-charcoal truncate">
                        {deliv.label}
                      </h4>
                      <p className="text-xs text-brand-charcoal/70 truncate">
                        📄 {deliv.fileName} • Emitido por{" "}
                        {formatDisplayName(deliv.uploadedBy || "Especialista")}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-brand-charcoal/10">
                      <button
                        type="button"
                        onClick={() => setPreviewDeliverable(deliv)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-brand-white border border-brand-charcoal/15 hover:border-brand-charcoal px-3 py-1.5 text-xs font-bold text-brand-charcoal transition-all cursor-pointer"
                      >
                        <Eye className="h-3.5 w-3.5 text-brand-red" />
                        <span>Previsualizar</span>
                      </button>

                      <a
                        href={deliv.fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        download
                        className="inline-flex items-center gap-1.5 rounded-full bg-brand-red hover:bg-brand-red/90 px-3.5 py-1.5 text-xs font-bold text-white transition-all cursor-pointer shadow-sm"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Descargar</span>
                      </a>

                      <button
                        type="button"
                        onClick={() => handleDeleteDeliverable(deliv)}
                        title="Eliminar entregable"
                        className="rounded-full p-2 text-brand-charcoal/50 hover:text-brand-red transition-colors cursor-pointer ml-auto"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-2xl bg-brand-platinum/30 p-5 text-center text-xs text-brand-charcoal/65">
                Aún no se ha emitido ningún entregable oficial para este
                expediente. Utiliza el formulario inferior para adjuntar el
                primero.
              </div>
            )}

            <form
              onSubmit={handleUploadDeliverable}
              className="rounded-2xl bg-brand-platinum/50 border border-brand-charcoal/10 p-5 sm:p-6 space-y-4 pt-5 border-t border-brand-platinum"
            >
              <div className="flex items-center gap-2">
                <PlusCircle className="h-4 w-4 text-brand-red" />
                <h4 className="font-display text-sm font-bold text-brand-charcoal">
                  Emitir Nuevo Entregable al Cliente
                </h4>
              </div>

              <div
                className={`grid grid-cols-1 gap-4 ${
                  isGroupApplication ? "md:grid-cols-3" : "md:grid-cols-2"
                }`}
              >
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-brand-charcoal">
                    Título o Nombre del Entregable
                  </label>
                  <input
                    type="text"
                    required
                    value={delivLabel}
                    onChange={(e) => setDelivLabel(e.target.value)}
                    placeholder={
                      isRescheduleOnly
                        ? "Ej. Nueva Confirmación de Cita CAS + Embajada"
                        : "Ej. Confirmación Oficial CEAC DS-160"
                    }
                    className={inputClass}
                  />
                </div>

                {isGroupApplication && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-brand-charcoal">
                      ¿A qué integrante corresponde?
                    </label>
                    <select
                      value={delivApplicantId}
                      onChange={(e) => setDelivApplicantId(e.target.value)}
                      className={inputClass}
                    >
                      <option value="all">Todo el grupo (General)</option>
                      <option value="primary">{clientName} (Titular)</option>
                      {coApplicants.map((co) => (
                        <option key={co.id} value={co.id}>
                          {formatDisplayName(co.fullName)} ({co.relationship})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-brand-charcoal">
                    Archivo PDF o Imagen Oficial
                  </label>
                  <label className="cursor-pointer group flex items-center justify-between h-11 rounded-xl border border-dashed border-brand-red/40 bg-brand-white px-3.5 text-xs font-semibold text-brand-charcoal hover:border-brand-red transition-all">
                    <span className="truncate">
                      {delivFile
                        ? `📄 ${delivFile.name}`
                        : "Seleccionar archivo PDF o imagen..."}
                    </span>
                    <span className="rounded bg-brand-red px-2.5 py-1 text-[10px] font-bold text-white uppercase shrink-0">
                      Explorar
                    </span>
                    <input
                      type="file"
                      accept=".pdf,image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) =>
                        setDelivFile(e.target.files?.[0] || null)
                      }
                    />
                  </label>
                </div>
              </div>

              <button
                type="submit"
                disabled={uploadingDeliv || !delivFile || !delivLabel.trim()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-brand-red px-6 py-3 text-xs font-bold text-white hover:bg-brand-charcoal disabled:opacity-50 transition-all cursor-pointer shadow-md"
              >
                <UploadCloud className="h-4 w-4" />
                <span>
                  {uploadingDeliv
                    ? "Emitiendo y notificando..."
                    : "Emitir Entregable y Notificar al Cliente"}
                </span>
              </button>
            </form>
          </section>

          {/* AGENDAMIENTO DE REUNIONES */}
          <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-4">
            <form onSubmit={handleScheduleMeeting} className="space-y-4">
              <div className="flex items-center gap-2.5 border-b border-brand-platinum pb-3.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal/10 text-brand-charcoal">
                  <Calendar className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-brand-charcoal">
                    Programar Simulacro 1-a-1 (Google Meet)
                  </h3>
                  <p className="text-xs text-brand-charcoal/70">
                    Envía citación automática con calendario al correo y Sala
                    Consular.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-brand-charcoal">
                    Motivo de Sesión
                  </label>
                  <input
                    type="text"
                    required
                    value={meetTitle}
                    onChange={(e) => setMeetTitle(e.target.value)}
                    placeholder="Ej. Simulacro Consular 1-a-1"
                    className={inputClass}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-brand-charcoal">
                    Fecha y Hora
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={meetDateTime}
                    onChange={(e) => setMeetDateTime(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-brand-charcoal">
                    Enlace Google Meet
                  </label>
                  <input
                    type="url"
                    value={meetUrl}
                    onChange={(e) => setMeetUrl(e.target.value)}
                    placeholder="https://meet.google.com/xxx..."
                    className={inputClass}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingMeet || !meetTitle.trim() || !meetDateTime}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-brand-charcoal px-6 py-3 text-xs font-bold text-white hover:bg-brand-red disabled:opacity-50 transition-all cursor-pointer shadow-md"
              >
                <Video className="h-4 w-4 text-brand-red" />
                <span>
                  {savingMeet
                    ? "Agendando..."
                    : "Agendar Sesión y Enviar Citación"}
                </span>
              </button>
            </form>

            {scheduledMeetings.length > 0 && (
              <div className="pt-6 border-t border-brand-platinum space-y-3">
                <span className="text-[11px] font-bold uppercase tracking-wider text-brand-charcoal/60 block">
                  Historial de Sesiones con {clientName} (
                  {scheduledMeetings.length})
                </span>
                <div className="relative pl-6 space-y-4 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-brand-platinum">
                  {scheduledMeetings.map((m) => (
                    <div
                      key={m.id}
                      className="relative rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10 space-y-2.5 text-xs transition-all hover:border-brand-charcoal/20"
                    >
                      <span className="absolute -left-6 top-4 h-3 w-3 rounded-full border-2 border-brand-white bg-brand-red ring-2 ring-brand-platinum" />

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-brand-charcoal">
                              {m.title}
                            </span>
                            {m.completed && (
                              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                                Completada
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-brand-charcoal/70">
                            📅{" "}
                            {new Date(m.dateTime).toLocaleString("es-CO", {
                              dateStyle: "full",
                              timeStyle: "short",
                            })}{" "}
                            • {formatDisplayName(m.advisorName)}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-brand-charcoal/10">
                        {m.meetUrl && (
                          <a
                            href={m.meetUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-charcoal hover:bg-brand-red px-3 py-1.5 text-[11px] font-bold text-white transition-colors"
                          >
                            <Video className="h-3 w-3 text-brand-red" />
                            <span>Google Meet</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}

                        <button
                          type="button"
                          onClick={() => downloadMeetingIcs(m, clientName)}
                          title="Descargar archivo .ics"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-brand-charcoal/15 bg-white hover:bg-brand-charcoal hover:text-white px-3 py-1.5 text-[11px] font-bold text-brand-charcoal transition-colors cursor-pointer"
                        >
                          <CalendarPlus className="h-3 w-3 text-brand-red" />
                          <span>.ics</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleMeetingCompleted(m.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-brand-charcoal/15 bg-white hover:bg-emerald-600 hover:text-white px-3 py-1.5 text-[11px] font-bold text-brand-charcoal transition-colors cursor-pointer"
                        >
                          <span>{m.completed ? "Reabrir" : "✓ Completar"}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDeleteMeeting(m.id)}
                          className="rounded-lg p-1.5 text-brand-charcoal/50 hover:text-brand-red transition-colors cursor-pointer ml-auto"
                          title="Cancelar / Eliminar sesión"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* =================================================================
          TAB 4: NOTAS DE EQUIPO (HANDOVER • ZERO-TRUST STAFF)
         ================================================================= */}
      {currentTab === "notas" && (
        <section className="rounded-3xl bg-brand-white border-2 border-brand-charcoal/15 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-brand-platinum pb-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                <MessageSquare className="h-5 w-5 text-brand-red" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-brand-charcoal">
                  Bitácora Interna de Equipo & Handover ({internalNotes.length})
                </h3>
                <p className="text-xs text-brand-charcoal/70">
                  Espacio confidencial exclusivo para asesores y
                  administradores. Invisible para el cliente bajo reglas
                  Zero-Trust.
                </p>
              </div>
            </div>

            <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-charcoal px-3 py-1 font-mono text-[10px] font-bold uppercase text-white self-start sm:self-auto">
              <Lock className="h-3 w-3 text-brand-red" />
              <span>SOLO STAFF • ZERO-TRUST</span>
            </span>
          </div>

          <form
            onSubmit={handleCreateInternalNote}
            className="rounded-2xl bg-brand-platinum/40 border border-brand-charcoal/10 p-4 sm:p-5 space-y-3.5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <label
                htmlFor="internal-note-input"
                className="text-xs font-bold text-brand-charcoal"
              >
                Registrar anotación interna de seguimiento o traspaso
              </label>
              <select
                aria-label="Categoría de nota interna"
                value={newNoteCategory}
                onChange={(e) =>
                  setNewNoteCategory(e.target.value as InternalNoteCategory)
                }
                className="h-9 rounded-xl bg-brand-white border border-brand-charcoal/15 px-3 text-xs font-bold text-brand-charcoal focus:border-brand-red focus:outline-none cursor-pointer"
              >
                <option value="handover">Traspaso / Handover</option>
                <option value="risk_214b">Riesgo / Perfil Consular</option>
                <option value="financial">Honorarios / Pagos</option>
                <option value="followup">Seguimiento Operativo</option>
              </select>
            </div>

            <textarea
              id="internal-note-input"
              rows={3}
              required
              value={newNoteContent}
              onChange={(e) => setNewNoteContent(e.target.value)}
              placeholder="Ej. Cliente indicó en el simulacro que viaja en octubre con su hermano. Reforzar soporte de arraigo laboral antes de radicar..."
              className="w-full rounded-xl bg-brand-white border border-brand-charcoal/15 p-3.5 text-xs sm:text-sm font-sans text-brand-charcoal placeholder:text-brand-charcoal/45 focus:border-brand-red focus:outline-none transition-all"
            />

            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] text-brand-charcoal/60">
                Se registrará automáticamente con tu nombre, rol y fecha/hora
                exacta.
              </span>
              <button
                type="submit"
                disabled={savingNote || !newNoteContent.trim()}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand-charcoal hover:bg-brand-red px-5 py-2.5 text-xs font-bold text-white disabled:opacity-50 transition-all cursor-pointer shadow-xs shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{savingNote ? "Guardando..." : "Guardar Nota"}</span>
              </button>
            </div>
          </form>

          {internalNotes.length === 0 ? (
            <div className="rounded-2xl bg-brand-platinum/25 p-6 text-center text-xs text-brand-charcoal/65">
              Aún no hay notas internas en este expediente. Usa el cuadro
              superior para dejar contexto al equipo.
            </div>
          ) : (
            <div className="space-y-3 max-h-[520px] overflow-y-auto pr-1">
              {internalNotes.map((note) => {
                const catMeta =
                  NOTE_CATEGORY_META[note.category] ||
                  NOTE_CATEGORY_META.handover;
                const isConfirmingDel = confirmingDeleteNoteId === note.id;
                const canDelete =
                  isAdmin || (user?.uid && note.authorId === user.uid);

                return (
                  <div
                    key={note.id}
                    className={`rounded-2xl p-4 border transition-all space-y-2.5 ${
                      note.pinned
                        ? "bg-amber-500/[0.06] border-amber-500/35"
                        : "bg-brand-platinum/30 border-brand-charcoal/10"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-charcoal text-white font-display text-xs font-bold">
                          {(note.authorName || "E").charAt(0).toUpperCase()}
                        </div>
                        <span className="text-xs font-bold text-brand-charcoal">
                          {formatDisplayName(note.authorName)}
                        </span>
                        <span className="rounded bg-brand-charcoal/10 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-brand-charcoal">
                          {note.authorRole === "admin" ? "Admin" : "Asesor"}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${catMeta.badgeClass}`}
                        >
                          {catMeta.label}
                        </span>
                        {note.pinned && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                            <Pin className="h-2.5 w-2.5" />
                            <span>Fijada</span>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-brand-charcoal/60">
                          {new Date(note.createdAt).toLocaleString("es-CO", {
                            year: "numeric",
                            month: "short",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>

                        <button
                          type="button"
                          onClick={() => handleTogglePinNote(note)}
                          title={
                            note.pinned
                              ? "Desfijar nota"
                              : "Fijar nota en la parte superior"
                          }
                          className={`rounded-lg p-1.5 transition-colors cursor-pointer ${
                            note.pinned
                              ? "bg-amber-500/20 text-amber-900"
                              : "text-brand-charcoal/45 hover:bg-brand-platinum hover:text-brand-charcoal"
                          }`}
                        >
                          <Pin className="h-3.5 w-3.5" />
                        </button>

                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!isConfirmingDel) {
                                setConfirmingDeleteNoteId(note.id);
                                setTimeout(
                                  () => setConfirmingDeleteNoteId(null),
                                  4000
                                );
                              } else {
                                handleDeleteInternalNote(note.id);
                              }
                            }}
                            title="Eliminar nota interna"
                            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-bold transition-all cursor-pointer ${
                              isConfirmingDel
                                ? "bg-brand-red text-white animate-pulse"
                                : "text-brand-charcoal/45 hover:text-brand-red"
                            }`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {isConfirmingDel && <span>¿Eliminar?</span>}
                          </button>
                        )}
                      </div>
                    </div>

                    <p className="text-xs sm:text-sm text-brand-charcoal/85 leading-relaxed whitespace-pre-line pl-9">
                      {note.content}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* =================================================================
          TAB 5: PLAN, GRUPO & AUDITORÍA
         ================================================================= */}
      {currentTab === "plan_auditoria" && (
        <div className="space-y-6">
          {/* GESTIÓN DE PLAN & ADD-ONS CON DOBLE CONFIRMACIÓN (SOLO ADMIN) */}
          {isAdmin && (
            <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-brand-platinum pb-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                    <SlidersHorizontal className="h-5 w-5 text-brand-red" />
                  </div>
                  <div>
                    <h3 className="font-display text-lg font-bold text-brand-charcoal">
                      Gestión de Plan & Add-ons (Doble Confirmación)
                    </h3>
                    <p className="text-xs text-brand-charcoal/70">
                      Actualiza el plan o activa módulos adicionales sin perder
                      el progreso ni los archivos cargados del cliente.
                    </p>
                  </div>
                </div>
                <span className="rounded-full bg-brand-platinum px-3 py-1 font-mono text-[10px] font-bold uppercase text-brand-charcoal self-start sm:self-auto">
                  Auditoría SIEM Activa
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <div className="lg:col-span-5 space-y-1.5">
                  <label className="block text-xs font-semibold text-brand-charcoal">
                    Plan Base del Expediente
                  </label>
                  <select
                    value={draftPlan}
                    onChange={(e) =>
                      handleDraftPlanChange(e.target.value as PlanTier)
                    }
                    className={inputClass}
                  >
                    <option value="Essential">Essential</option>
                    <option value="Priority Pro">Priority Pro</option>
                    <option value="VIP">VIP Concierge</option>
                    {appData.destination === "USA" && (
                      <option value="Adelanto de Cita">
                        Solo Adelanto de Cita
                      </option>
                    )}
                  </select>
                </div>

                <div className="lg:col-span-7 space-y-1.5">
                  <span className="block text-xs font-semibold text-brand-charcoal">
                    Add-ons Habilitados
                  </span>
                  <div className="flex flex-wrap gap-2.5 pt-0.5">
                    {availableAddOnsForCase.map((addon) => {
                      const isActive = draftAddOns.includes(addon.id);
                      return (
                        <button
                          key={addon.id}
                          type="button"
                          onClick={() => handleToggleDraftAddOn(addon.id)}
                          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold border transition-all cursor-pointer ${
                            isActive
                              ? "bg-brand-charcoal text-white border-brand-charcoal shadow-xs"
                              : "bg-brand-platinum/40 text-brand-charcoal/80 border-brand-charcoal/15 hover:border-brand-red"
                          }`}
                        >
                          {renderAddOnIcon(
                            addon.id,
                            `h-3.5 w-3.5 shrink-0 ${
                              isActive
                                ? "text-brand-red"
                                : "text-brand-charcoal/55"
                            }`
                          )}
                          <span>{addon.label}</span>
                          {isActive && (
                            <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {hasPendingServiceChanges && (
                <div className="rounded-2xl bg-amber-500/10 border border-amber-500/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-amber-950">
                      {confirmingServiceChange
                        ? `¿Confirmar cambio definitivo a "${draftPlan}"${
                            draftAddOns.length > 0
                              ? ` (${draftAddOns.map(getAddOnLabel).join(", ")})`
                              : ""
                          }?`
                        : "Tienes cambios pendientes en el plan o Add-ons de este cliente."}
                    </p>
                    <p className="text-[11px] text-amber-900/80">
                      {confirmingServiceChange
                        ? "Esta acción actualizará el portal del cliente en tiempo real, enviará una notificación y quedará registrada en el SIEM."
                        : "Haz clic en el botón para iniciar la doble confirmación."}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!confirmingServiceChange ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setDraftPlan(appData.planTier);
                            setDraftAddOns(currentAddOns);
                          }}
                          className="rounded-full border border-brand-charcoal/20 bg-white px-4 py-2 text-xs font-bold text-brand-charcoal hover:bg-brand-platinum transition-all cursor-pointer"
                        >
                          Descartar
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingServiceChange(true)}
                          className="rounded-full bg-brand-charcoal hover:bg-brand-red px-5 py-2 text-xs font-bold text-white transition-all cursor-pointer"
                        >
                          Aplicar Cambios
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={savingServiceChange}
                          onClick={() => setConfirmingServiceChange(false)}
                          className="rounded-full border border-brand-charcoal/20 bg-white px-4 py-2 text-xs font-bold text-brand-charcoal hover:bg-brand-platinum transition-all cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={savingServiceChange}
                          onClick={handleConfirmServiceChanges}
                          className="inline-flex items-center gap-1.5 rounded-full bg-brand-red hover:bg-brand-red/90 px-5 py-2 text-xs font-bold text-white shadow-md disabled:opacity-60 transition-all cursor-pointer"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>
                            {savingServiceChange
                              ? "Aplicando..."
                              : "Sí, Confirmar y Notificar"}
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* GESTIÓN DE INTEGRANTES DEL GRUPO FAMILIAR / PAREJA (SOLO ADMIN) */}
          {isAdmin && (
            <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-brand-platinum pb-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                    <Users className="h-5 w-5 text-brand-red" />
                  </div>
                  <div>
                    <h3 className="font-display text-lg font-bold text-brand-charcoal">
                      Integrantes del Grupo Familiar / Pareja (
                      {coApplicants.length + 1})
                    </h3>
                    <p className="text-xs text-brand-charcoal/70">
                      Agrega o retira acompañantes bajo el mismo acceso del
                      titular con doble confirmación y auditoría SIEM.
                    </p>
                  </div>
                </div>
              </div>

              {/* Lista de integrantes actuales */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between rounded-xl bg-brand-platinum/40 p-3.5 border border-brand-charcoal/10 text-xs">
                  <div className="flex items-center gap-2.5">
                    <span className="font-bold text-brand-charcoal">
                      {clientName}
                    </span>
                    <span className="rounded-full bg-brand-charcoal px-2.5 py-0.5 text-[10px] font-bold text-white uppercase">
                      Titular Principal
                    </span>
                  </div>
                  <span className="text-[11px] text-brand-charcoal/65">
                    Formulario: {countFilledFormFields(appData.formData)} campos
                  </span>
                </div>

                {coApplicants.map((co) => {
                  const isConfirmingRemove = confirmingRemoveCoId === co.id;
                  return (
                    <div
                      key={co.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-brand-platinum/25 p-3.5 border border-brand-charcoal/10 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-brand-charcoal">
                          {formatDisplayName(co.fullName)}
                        </span>
                        <span className="rounded-full bg-brand-white border border-brand-charcoal/15 px-2.5 py-0.5 text-[10px] font-bold text-brand-charcoal">
                          {co.relationship}
                        </span>
                        {co.isMinor && (
                          <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-900">
                            Menor de edad
                          </span>
                        )}
                        <span className="text-[11px] text-brand-charcoal/60">
                          • {countFilledFormFields(co.formData)} campos
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {isConfirmingRemove ? (
                          <>
                            <button
                              type="button"
                              disabled={savingCoAction}
                              onClick={() => setConfirmingRemoveCoId(null)}
                              className="rounded-full border border-brand-charcoal/20 bg-white px-3 py-1 text-[11px] font-bold text-brand-charcoal cursor-pointer"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              disabled={savingCoAction}
                              onClick={() => handleConfirmRemoveCoApplicant(co)}
                              className="rounded-full bg-brand-red px-3.5 py-1 text-[11px] font-bold text-white animate-pulse cursor-pointer"
                            >
                              {savingCoAction
                                ? "Retirando..."
                                : "¿Confirmar retiro y purga?"}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmingRemoveCoId(co.id)}
                            className="inline-flex items-center gap-1 rounded-full border border-brand-red/25 bg-brand-red/5 hover:bg-brand-red hover:text-white px-3 py-1 text-[11px] font-bold text-brand-red transition-all cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Retirar</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Formulario para agregar nuevo acompañante al caso en curso */}
              <div className="rounded-2xl bg-brand-platinum/35 border border-brand-charcoal/10 p-4 space-y-3.5">
                <span className="block text-xs font-bold text-brand-charcoal">
                  Añadir nuevo acompañante a este expediente
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                  <div className="sm:col-span-5">
                    <input
                      type="text"
                      value={newCoName}
                      onChange={(e) => {
                        setNewCoName(e.target.value);
                        setConfirmingAddCo(false);
                      }}
                      placeholder="Nombre completo del nuevo integrante"
                      className={inputClass}
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <select
                      aria-label="Parentesco del nuevo integrante"
                      value={newCoRelationship}
                      onChange={(e) => {
                        setNewCoRelationship(
                          e.target.value as CoApplicantRelationship
                        );
                        setConfirmingAddCo(false);
                      }}
                      className={inputClass}
                    >
                      {RELATIONSHIPS.map((rel) => (
                        <option key={rel} value={rel}>
                          {rel}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-brand-charcoal cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={newCoIsMinor}
                        onChange={(e) => {
                          setNewCoIsMinor(e.target.checked);
                          setConfirmingAddCo(false);
                        }}
                        className="h-4 w-4 rounded border-brand-charcoal/30 text-brand-red focus:ring-brand-red cursor-pointer"
                      />
                      <span>Es menor de edad</span>
                    </label>
                  </div>
                </div>

                {newCoName.trim() && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-brand-charcoal/10">
                    <p className="text-[11px] font-semibold text-brand-charcoal/75">
                      {confirmingAddCo
                        ? `¿Confirmar alta de "${formatDisplayName(
                            newCoName
                          )}" (${newCoRelationship}) en este grupo?`
                        : "Se habilitarán su formulario y bóveda bajo el login del titular."}
                    </p>
                    <div className="flex items-center gap-2 shrink-0">
                      {!confirmingAddCo ? (
                        <button
                          type="button"
                          onClick={() => setConfirmingAddCo(true)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-brand-charcoal hover:bg-brand-red px-5 py-2 text-xs font-bold text-white transition-all cursor-pointer"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          <span>Agregar Integrante</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={savingCoAction}
                            onClick={() => setConfirmingAddCo(false)}
                            className="rounded-full border border-brand-charcoal/20 bg-white px-4 py-2 text-xs font-bold text-brand-charcoal cursor-pointer"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={savingCoAction}
                            onClick={handleConfirmAddCoApplicant}
                            className="inline-flex items-center gap-1.5 rounded-full bg-brand-red hover:bg-brand-red/90 px-5 py-2 text-xs font-bold text-white shadow-md disabled:opacity-60 cursor-pointer"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>
                              {savingCoAction
                                ? "Agregando..."
                                : "Sí, Confirmar y Notificar"}
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* BITÁCORA DE AUDITORÍA */}
          <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
            <div className="flex items-center justify-between border-b border-brand-platinum pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                  <History className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-brand-charcoal">
                    Bitácora de Auditoría del Expediente ({caseAuditLogs.length}{" "}
                    eventos)
                  </h3>
                  <p className="text-xs text-brand-charcoal/70">
                    Historial cronológico inmutable de todas las acciones sobre
                    este caso.
                  </p>
                </div>
              </div>
            </div>

            {caseAuditLogs.length === 0 ? (
              <p className="text-xs text-brand-charcoal/60 py-6 text-center">
                Aún no hay eventos registrados en la bitácora de este
                expediente.
              </p>
            ) : (
              <div className="divide-y divide-brand-platinum max-h-[500px] overflow-y-auto pr-1">
                {caseAuditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-brand-charcoal">
                          {log.action}
                        </span>
                        <span className="rounded bg-brand-platinum px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-brand-charcoal">
                          {log.actorName} ({log.actorRole})
                        </span>
                      </div>
                      <p className="text-brand-charcoal/70">{log.details}</p>
                    </div>
                    <span className="font-mono text-[11px] text-brand-charcoal/55 shrink-0">
                      {new Date(log.timestamp).toLocaleString("es-CO", {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* VISUALIZADOR INTERNO SEGURO (IMG PARA IMÁGENES / IFRAME SIN REFERRER PARA PDF) */}
      {(previewVaultDoc || previewDeliverable) && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 sm:p-8"
          onClick={() => {
            setPreviewVaultDoc(null);
            setPreviewDeliverable(null);
          }}
        >
          <div
            className="w-full max-w-5xl rounded-3xl bg-brand-white border border-brand-charcoal/20 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 bg-brand-charcoal text-white">
              <div className="min-w-0 pr-4">
                <span className="font-mono text-[10px] font-bold uppercase text-brand-red block">
                  VISOR OFICIAL • PRESIONA ESC PARA CERRAR
                </span>
                <h3 className="font-display text-base font-bold truncate">
                  {activePreviewTitle} — {activePreviewFileName}
                </h3>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {activePreviewUrl && (
                  <a
                    href={activePreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-full bg-white/10 hover:bg-brand-red px-4 py-1.5 text-xs font-bold text-white transition-colors"
                  >
                    <span>Abrir en Pestaña Nueva</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPreviewVaultDoc(null);
                    setPreviewDeliverable(null);
                  }}
                  className="rounded-xl bg-white/10 hover:bg-brand-red p-2 text-white transition-colors cursor-pointer"
                  aria-label="Cerrar visualizador (Esc)"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-brand-platinum overflow-auto min-h-[72vh] flex items-center justify-center p-4">
              {activePreviewIsImage ? (
                <img
                  src={activePreviewUrl}
                  alt={activePreviewTitle}
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-[76vh] rounded-xl object-contain shadow-lg bg-white"
                />
              ) : (
                <iframe
                  src={activePreviewUrl}
                  title={activePreviewTitle}
                  referrerPolicy="no-referrer"
                  className="w-full h-[78vh] border-0 bg-white rounded-xl"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminCaseWorkspacePage() {
  return (
    <DashboardLayout>
      <Suspense fallback={<DashboardContentSkeleton />}>
        <AdminCaseWorkspaceContent />
      </Suspense>
    </DashboardLayout>
  );
}