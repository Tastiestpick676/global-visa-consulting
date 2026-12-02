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
  doc,
  getDoc,
  getDocs,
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
  OfficialDeliverableItem,
  PlanTier,
  RescheduleStatus,
  ScheduledMeetingItem,
  UserProfile,
  VaultDocumentItem,
  VisaApplication,
} from "@/types/visa";
import {
  ADDON_CATALOG,
  buildAuditLogEntry,
  calculateApplicationMetrics,
  downloadMeetingIcs,
  formatDisplayName,
  getAddOnLabel,
  getDefaultDocumentsByDestination,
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
  Mail,
  Clock,
  History,
  X,
  Download,
  FileCheck2,
  PlusCircle,
  SlidersHorizontal,
  Save,
} from "lucide-react";

const inputClass =
  "h-11 w-full rounded-xl bg-brand-platinum/50 border border-brand-charcoal/15 px-3.5 text-sm font-sans text-brand-charcoal focus:bg-brand-white focus:border-brand-red focus:outline-none transition-all";

function maskSensitiveValue(raw?: string): string {
  if (!raw || raw.trim().length === 0) return "Pendiente";
  const clean = raw.trim();
  if (clean.length <= 4) return "****";
  return `${"•".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

function AdminCaseWorkspaceContent() {
  const params = useParams();
  const router = useRouter();
  const caseId = String(params?.id || "");
  const { profile } = useAuth();

  const [appData, setAppData] = useState<VisaApplication | null>(null);
  const [staffList, setStaffList] = useState<UserProfile[]>([]);
  const [loadingCase, setLoadingCase] = useState(true);

  const [piiRevealed, setPiiRevealed] = useState(false);
  const [unmaskedVaultPii, setUnmaskedVaultPii] = useState<{
    nationalId?: string;
    passportNumber?: string;
    monthlyIncomeCop?: string;
    mobilePhone?: string;
  } | null>(null);

  const [previewVaultDoc, setPreviewVaultDoc] =
    useState<VaultDocumentItem | null>(null);
  const [previewDeliverable, setPreviewDeliverable] =
    useState<OfficialDeliverableItem | null>(null);

  // Gestión de Plan & Add-ons con Doble Confirmación (Solo Admin)
  const [draftPlan, setDraftPlan] = useState<PlanTier>("Priority Pro");
  const [draftAddOns, setDraftAddOns] = useState<AddOnType[]>([]);
  const [confirmingServiceChange, setConfirmingServiceChange] = useState(false);
  const [savingServiceChange, setSavingServiceChange] = useState(false);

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
  const [reviewingDocId, setReviewingDocId] = useState<string | null>(null);
  const [reviewActionType, setReviewActionType] = useState<
    "verified" | "rejected" | null
  >(null);

  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [confirmingDeleteDocId, setConfirmingDeleteDocId] = useState<
    string | null
  >(null);

  const [delivLabel, setDelivLabel] = useState("");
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

      // Conserva documentos existentes; si sube de Solo Adelanto a plan completo y no tenía docs, los inicializa
      const existingDocs = Array.isArray(appData.documents)
        ? appData.documents
        : [];
      const nextDocuments =
        !nextIsRescheduleOnly && existingDocs.length === 0
          ? getDefaultDocumentsByDestination(appData.destination)
          : existingDocs;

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

      if (rescheduleStatus === "rescheduled" && previousStatus !== "rescheduled") {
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

  const handleToggleRevealPii = async () => {
    if (!appData || !profile) return;
    const nextState = !piiRevealed;

    if (nextState && !unmaskedVaultPii) {
      try {
        const vaultSnap = await getDoc(
          doc(db, "applications", appData.id, "private_pii", "vault")
        );
        if (vaultSnap.exists()) {
          setUnmaskedVaultPii(vaultSnap.data());
        }
      } catch {}
    }

    setPiiRevealed(nextState);

    if (nextState) {
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );
      await recordSystemLog({
        category: "PII_VAULT",
        eventType: "Acceso a Bóveda Subcolección PII (private_pii/vault)",
        outcome: "INFO",
        actorEmail: profile.email,
        actorName: profile.fullName,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: `${formatDisplayName(
          profile.fullName
        )} descargó y reveló bajo demanda los campos sensibles de la subcolección aislada private_pii.`,
      });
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

    const rawDocs = appData.documents;
    const baseDocs: VaultDocumentItem[] =
      Array.isArray(rawDocs) && rawDocs.length > 0
        ? rawDocs
        : getDefaultDocumentsByDestination(appData.destination);

    const customFeedback = (docFeedbackMap[docItem.id] || "").trim();
    if (verdict === "rejected" && !customFeedback) {
      setErrorMsg(
        "Por favor escribe una observación indicando al cliente qué debe ajustar en el documento."
      );
      return;
    }

    setReviewingDocId(docItem.id);
    setReviewActionType(verdict);
    setErrorMsg("");

    try {
      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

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

      const nextMetrics = calculateApplicationMetrics({
        ...appData,
        documents: updatedDocs,
      });

      const audit = buildAuditLogEntry(
        `Dictamen Bóveda PII (${
          verdict === "verified" ? "VERIFICADO" : "RECHAZADO"
        }): ${docItem.title}`,
        verdict === "rejected"
          ? `Motivo de ajuste: ${customFeedback}`
          : `Documento validado por ${cleanActor}.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        documents: updatedDocs,
        progressPercentage: nextMetrics.progressPercentage,
        currentStep: nextMetrics.currentStep,
        status: nextMetrics.autoStatus,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: `Auditoría de Soporte PII (${
          verdict === "verified" ? "Verificado" : "Rechazado"
        })`,
        outcome: verdict === "verified" ? "SUCCESS" : "WARNING",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} - ${docItem.title}`,
        details:
          verdict === "verified"
            ? `Soporte "${docItem.title}" aprobado.`
            : `Soporte "${docItem.title}" rechazado: ${customFeedback}`,
      });

      await sendInternalNotification(
        appData.id,
        verdict === "verified"
          ? `Documento Verificado: ${docItem.title}`
          : `Ajuste Requerido: ${docItem.title}`,
        verdict === "verified"
          ? `Tu especialista legal aprobó "${docItem.title}" en la Bóveda.`
          : `Observación en "${docItem.title}": ${customFeedback}`,
        "/dashboard/boveda"
      );

      if (appData.clientEmail) {
        await sendTransactionalEmail({
          to: appData.clientEmail,
          subject:
            verdict === "verified"
              ? `✓ Soporte Verificado: ${docItem.title}`
              : `⚠️ Ajuste Requerido en Bóveda: ${docItem.title}`,
          clientName,
          title:
            verdict === "verified"
              ? `Documento Aprobado: ${docItem.title}`
              : `Observación Legal en: ${docItem.title}`,
          message:
            verdict === "verified"
              ? `Tu especialista legal (${cleanActor}) ha auditado y verificado satisfactoriamente tu documento "${docItem.title}".`
              : `Tu especialista legal revisó "${docItem.title}" e indicó el siguiente ajuste necesario: "${customFeedback}". Por favor sube la versión corregida en tu Bóveda Documental.`,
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
      setReviewingDocId(null);
      setReviewActionType(null);
    }
  };

  const handleDeleteSingleDocument = async (docItem: VaultDocumentItem) => {
    if (!appData || !profile) return;

    setDeletingDocId(docItem.id);
    try {
      if (docItem.storagePath) {
        try {
          await deleteObject(ref(storage, docItem.storagePath));
        } catch {}
      }

      const rawDocs =
        Array.isArray(appData.documents) && appData.documents.length > 0
          ? appData.documents
          : getDefaultDocumentsByDestination(appData.destination);

      const updatedDocs: VaultDocumentItem[] = rawDocs.map((d) =>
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

      const nextMetrics = calculateApplicationMetrics({
        ...appData,
        documents: updatedDocs,
      });

      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const audit = buildAuditLogEntry(
        `Eliminación Individual de Soporte: ${docItem.title}`,
        `Archivo eliminado de Storage y requisito restablecido a pendiente por ${cleanActor}.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        documents: updatedDocs,
        progressPercentage: nextMetrics.progressPercentage,
        currentStep: nextMetrics.currentStep,
        status: nextMetrics.autoStatus,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: `Eliminación Individual de Archivo (${docItem.title})`,
        outcome: "WARNING",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} - ${docItem.title}`,
        details: `El asesor eliminó el archivo "${
          docItem.fileName || docItem.title
        }" y restableció el requisito a pendiente.`,
      });

      setFeedback(`Archivo de "${docItem.title}" eliminado correctamente.`);
      await fetchCaseDetails();
    } catch {
      setErrorMsg("No se pudo eliminar el archivo seleccionado.");
    } finally {
      setDeletingDocId(null);
      setConfirmingDeleteDocId(null);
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
      const storagePath = `vault/${appData.id}/deliverable_${Date.now()}_${safeName}`;
      const fileRef = ref(storage, storagePath);

      await uploadBytes(fileRef, delivFile);
      const fileUrl = await getDownloadURL(fileRef);

      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const newDeliv: OfficialDeliverableItem = {
        id: `deliv_${Date.now()}`,
        label: delivLabel.trim(),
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
        `Emisión de Entregable Oficial: ${newDeliv.label}`,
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
        targetResource: `${clientName} (${appData.destination})`,
        details: `Entregable "${newDeliv.label}" puesto a disposición del cliente.`,
      });

      await sendInternalNotification(
        appData.id,
        `Nuevo Entregable Oficial: ${newDeliv.label}`,
        `Tu especialista ha emitido "${newDeliv.label}". Ya puedes descargarlo desde tu portal.`,
        "/dashboard"
      );

      if (appData.clientEmail) {
        await sendTransactionalEmail({
          to: appData.clientEmail,
          subject: `📄 Documento Oficial Emitido: ${newDeliv.label}`,
          clientName,
          title: `Entregable Listo: ${newDeliv.label}`,
          message: `Tu especialista legal (${cleanActor}) ha emitido tu documento oficial "${newDeliv.label}" (${newDeliv.fileName}). Ya se encuentra disponible para descarga en tu portal privado.`,
          ctaLabel: "Descargar mi Entregable Oficial",
          ctaUrl: "/dashboard",
          actorEmail: profile.email,
          actorName: cleanActor,
          actorRole: profile.role,
        });
      }

      setDelivLabel("");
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

  const handleZeroTrustPurgeVault = async () => {
    if (!appData || !profile) return;
    const confirmed = window.confirm(
      "¿Ejecutar Purga Criptográfica Zero-Trust Final? Se eliminarán definitivamente todos los archivos sensibles de este expediente ya concluido."
    );
    if (!confirmed) return;

    setPurgingVault(true);
    try {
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

      const cleanActor = formatDisplayName(profile.fullName);
      const clientName = formatDisplayName(
        appData.formData?.fullName || appData.clientName || "Cliente"
      );

      const audit = buildAuditLogEntry(
        "Ejecución de Purga Definitiva Zero-Trust",
        `Todos los soportes sensibles fueron eliminados de Firebase Storage tras concluir el trámite.`,
        cleanActor,
        profile.role
      );

      await updateDoc(doc(db, "applications", appData.id), {
        documents: purgedDocs,
        auditLogs: [audit, ...(appData.auditLogs || [])],
        updatedAt: new Date().toISOString(),
      });

      await recordSystemLog({
        category: "PII_VAULT",
        eventType: "Purga Criptográfica Definitiva (Zero-Trust)",
        outcome: "CRITICAL",
        actorEmail: profile.email,
        actorName: cleanActor,
        actorRole: profile.role,
        targetResource: `${clientName} (${appData.destination})`,
        details: `Se destruyeron permanentemente los archivos PII en Storage tras finalizar el proceso.`,
      });

      setFeedback(
        "Purga Criptográfica Zero-Trust completada y registrada en el SIEM."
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
  const fd = appData.formData || {};
  const docsList: VaultDocumentItem[] =
    Array.isArray(appData.documents) && appData.documents.length > 0
      ? appData.documents
      : getDefaultDocumentsByDestination(appData.destination);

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

  return (
    <div className="space-y-8 font-sans">
      {/* CABECERA DEL WORKSPACE */}
      <div className="rounded-3xl bg-brand-charcoal text-white p-6 sm:p-8 border border-white/10 shadow-lg space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-5">
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => router.push("/dashboard/admin?tab=gobernanza")}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-white/70 hover:text-brand-red transition-colors mb-1 cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Volver al Monitor de Operaciones</span>
            </button>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-2xl sm:text-3xl font-bold">
                {clientName}
              </h2>
              <span className="rounded-full bg-brand-red px-3 py-0.5 font-mono text-[10px] font-bold uppercase">
                {appData.destination === "JAPAN"
                  ? "🇯🇵 Japón MOFA"
                  : "🇺🇸 EE. UU. B1/B2"}
              </span>
              <span className="rounded-full bg-white/10 px-3 py-0.5 font-mono text-[10px] font-bold uppercase">
                Plan {appData.planTier}
              </span>
              {currentAddOns.map((addon) => (
                <span
                  key={addon}
                  className="rounded-full bg-emerald-500/20 border border-emerald-400/30 px-3 py-0.5 font-mono text-[10px] font-bold uppercase text-emerald-300"
                >
                  + {getAddOnLabel(addon)}
                </span>
              ))}
            </div>
            <p className="text-xs text-white/70 flex items-center gap-2">
              <Mail className="h-3.5 w-3.5 text-brand-red" />
              <span>{appData.clientEmail}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 text-brand-red shrink-0" />
              <select
                aria-label="Asignar especialista legal"
                value={appData.assignedAdvisorId || ""}
                onChange={(e) => handleAssignAdvisor(e.target.value)}
                className="h-10 rounded-full bg-white/10 border border-white/15 px-4 text-xs font-bold text-white focus:outline-none focus:border-brand-red cursor-pointer"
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

            <button
              type="button"
              onClick={() => handleUpdateFinalConsularStatus("approved")}
              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-bold text-white transition-all cursor-pointer"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Visa Aprobada</span>
            </button>

            <button
              type="button"
              onClick={() => handleUpdateFinalConsularStatus("rejected")}
              className="inline-flex items-center gap-1.5 rounded-full bg-brand-red hover:bg-brand-red/90 px-4 py-2 text-xs font-bold text-white transition-all cursor-pointer"
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>Rechazada</span>
            </button>
          </div>
        </div>

        {/* CONTROL DE ENMASCARAMIENTO PII (SOLO PARA TRÁMITES COMPLETOS) */}
        {!isRescheduleOnly && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl bg-white/5 border border-white/10 p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-red/20 text-brand-red">
                <Lock className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs font-bold text-white">
                  Aislamiento Criptográfico y Bóveda Segura de Datos PII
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
        )}
      </div>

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
                  Actualiza el plan o activa módulos adicionales sin perder el
                  progreso ni los archivos cargados del cliente.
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
                      <span
                        className={`h-2 w-2 rounded-full ${
                          isActive ? "bg-brand-red" : "bg-brand-charcoal/25"
                        }`}
                      />
                      <span>+ {addon.label}</span>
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
                          ? ` + ${draftAddOns.map(getAddOnLabel).join(", ")}`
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

      {/* PANEL DE CONTROL DE ADELANTO DE CITA (VISIBLE SI TIENE PLAN O ADD-ON DE ADELANTO) */}
      {showRescheduleControl && (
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

      {/* RESPUESTAS DEL FORMULARIO INTELIGENTE (OCULTO PARA SOLO ADELANTO) */}
      {!isRescheduleOnly && (
        <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex items-center justify-between border-b border-brand-platinum pb-4">
            <div className="flex items-center gap-2.5">
              <FileText className="h-5 w-5 text-brand-red" />
              <h3 className="font-display text-lg font-bold text-brand-charcoal">
                Respuestas del Formulario Inteligente (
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
                CÉDULA / DNI (PII)
              </span>
              <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                {piiRevealed
                  ? unmaskedVaultPii?.nationalId || fd.nationalId || "Pendiente"
                  : maskSensitiveValue(fd.nationalId)}
              </p>
            </div>

            <div className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
              <span className="text-[10px] font-mono font-bold uppercase text-brand-red block">
                PASAPORTE (PII)
              </span>
              <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                {piiRevealed
                  ? unmaskedVaultPii?.passportNumber ||
                    fd.passportNumber ||
                    "Pendiente"
                  : maskSensitiveValue(fd.passportNumber)}
              </p>
            </div>

            <div className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
              <span className="text-[10px] font-mono font-bold uppercase text-brand-red block">
                INGRESOS MENSUALES (PII)
              </span>
              <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                {piiRevealed
                  ? unmaskedVaultPii?.monthlyIncomeCop ||
                    fd.monthlyIncomeCop ||
                    "Pendiente"
                  : maskSensitiveValue(fd.monthlyIncomeCop)}
              </p>
            </div>

            <div className="rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
              <span className="text-[10px] font-mono font-bold uppercase text-brand-red block">
                TELÉFONO MÓVIL (PII)
              </span>
              <p className="font-mono text-sm font-bold text-brand-charcoal mt-1">
                {piiRevealed
                  ? unmaskedVaultPii?.mobilePhone ||
                    fd.mobilePhone ||
                    "Pendiente"
                  : maskSensitiveValue(fd.mobilePhone)}
              </p>
            </div>

            <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
              <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                Fecha Llegada & Duración
              </span>
              <p className="font-bold text-brand-charcoal mt-1">
                {fd.intendedArrivalDate || "---"} (
                {fd.intendedStayDuration || "---"})
              </p>
            </div>

            <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
              <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                Ciudades Destino
              </span>
              <p className="font-bold text-brand-charcoal mt-1">
                {fd.destinationCities || "Pendiente"}
              </p>
            </div>

            <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
              <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                Empresa y Cargo
              </span>
              <p className="font-bold text-brand-charcoal mt-1">
                {fd.employerOrBusinessName || "---"} • {fd.jobTitle || "---"}
              </p>
            </div>

            <div className="rounded-2xl bg-brand-platinum/30 p-4 border border-brand-platinum">
              <span className="text-[10px] font-bold uppercase text-brand-charcoal/60 block">
                Rechazos Previos / Viajes
              </span>
              <p className="font-bold text-brand-charcoal mt-1">
                Rechazos: {fd.previousVisaRefusal || "No"} •{" "}
                {fd.internationalTravelHistory || "Sin viajes"}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* BÓVEDA DOCUMENTAL DEL EXPEDIENTE (OCULTA PARA SOLO ADELANTO) */}
      {!isRescheduleOnly && (
        <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-brand-platinum pb-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                <FolderLock className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-brand-charcoal">
                  Bóveda Documental del Expediente ({docsList.length}{" "}
                  requisitos)
                </h3>
                <p className="text-xs text-brand-charcoal/70">
                  Revisa, previsualiza, descarga o emite dictamen sobre los
                  soportes subidos por el cliente.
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
                    ? "Purgando Storage..."
                    : "Purga Post-Trámite (Zero-Trust)"}
                </span>
              </button>
            )}
          </div>

          <div className="divide-y divide-brand-platinum border border-brand-charcoal/10 rounded-2xl overflow-hidden">
            {docsList.map((docItem) => {
              const hasUploadedFile = Boolean(docItem.fileUrl);
              const isVerified = docItem.status === "verified";
              const isRejected = docItem.status === "rejected";
              const isThisDocReviewing = reviewingDocId === docItem.id;
              const isThisDocDeleting = deletingDocId === docItem.id;
              const isConfirmingDelete = confirmingDeleteDocId === docItem.id;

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
                  key={docItem.id}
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
                                setConfirmingDeleteDocId(docItem.id);
                                setTimeout(
                                  () => setConfirmingDeleteDocId(null),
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
                              setConfirmingDeleteDocId(docItem.id);
                              setTimeout(
                                () => setConfirmingDeleteDocId(null),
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
                            value={docFeedbackMap[docItem.id] || ""}
                            onChange={(e) =>
                              setDocFeedbackMap((prev) => ({
                                ...prev,
                                [docItem.id]: e.target.value,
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
      )}

      {/* SECCIÓN UNIFICADA DE ENTREGABLES OFICIALES */}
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
                  <span className="font-mono text-[10px] font-bold uppercase text-brand-red block">
                    DOCUMENTO OFICIAL • GVC
                  </span>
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
            Aún no se ha emitido ningún entregable oficial para este expediente.
            Utiliza el formulario inferior para adjuntar el primero.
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

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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
                    : "Ej. Confirmación Oficial CEAC DS-160 / Schedule of Stay"
                }
                className={inputClass}
              />
            </div>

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
                  accept=".pdf,image/*"
                  className="hidden"
                  onChange={(e) => setDelivFile(e.target.files?.[0] || null)}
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
              {savingMeet ? "Agendando..." : "Agendar Sesión y Enviar Citación"}
            </span>
          </button>
        </form>

        {/* LISTA DE SESIONES AGENDADAS */}
        {scheduledMeetings.length > 0 && (
          <div className="pt-6 border-t border-brand-platinum space-y-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-brand-charcoal/60 block">
              Historial de Sesiones con {clientName} ({scheduledMeetings.length}
              )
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
                Historial cronológico inmutable de todas las acciones sobre este
                caso.
              </p>
            </div>
          </div>
        </div>

        {caseAuditLogs.length === 0 ? (
          <p className="text-xs text-brand-charcoal/60 py-6 text-center">
            Aún no hay eventos registrados en la bitácora de este expediente.
          </p>
        ) : (
          <div className="divide-y divide-brand-platinum max-h-96 overflow-y-auto pr-1">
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

      {/* VISUALIZADOR INTERNO */}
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
                  {previewVaultDoc?.title || previewDeliverable?.label} —{" "}
                  {previewVaultDoc?.fileName || previewDeliverable?.fileName}
                </h3>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {(previewVaultDoc?.fileUrl || previewDeliverable?.fileUrl) && (
                  <a
                    href={
                      previewVaultDoc?.fileUrl || previewDeliverable?.fileUrl
                    }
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

            <div className="flex-1 bg-brand-platinum overflow-auto min-h-[72vh] flex items-center justify-center">
              <iframe
                src={previewVaultDoc?.fileUrl || previewDeliverable?.fileUrl}
                title={previewVaultDoc?.title || previewDeliverable?.label}
                className="w-full h-[78vh] border-0 bg-white"
              />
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