// lib/firebase/db.ts
import { auth, db } from "./config";
import { onAuthStateChanged, User } from "firebase/auth";
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import {
  AddOnType,
  AppNotification,
  ApplicationStatus,
  AuditLogEntry,
  CoApplicantItem,
  DestinationCountry,
  PlanTier,
  PreApprovedCoApplicant,
  ScheduledMeetingItem,
  SmartFormData,
  SystemLogCategory,
  SystemLogEntry,
  SystemLogOutcome,
  UserProfile,
  UserRole,
  VaultDocumentItem,
  VisaApplication,
} from "@/types/visa";

export const CURRENT_TERMS_VERSION = "2026.1";

export const ADDON_CATALOG: Record<
  AddOnType,
  {
    id: AddOnType;
    label: string;
    shortLabel: string;
    description: string;
    allowedDestinations: DestinationCountry[];
  }
> = {
  adelanto_cita: {
    id: "adelanto_cita",
    label: "Adelanto de Cita Consular",
    shortLabel: "Adelanto de Cita",
    description:
      "Monitoreo prioritario de cupos tempranos en Embajada EE. UU. con radar Antes vs. Después.",
    allowedDestinations: ["USA"],
  },
  simulacro_1a1: {
    id: "simulacro_1a1",
    label: "Simulacro Consular 1-a-1",
    shortLabel: "Simulacro 1-a-1",
    description:
      "Habilita la Sala Consular, guías estratégicas y agendamiento de sesión 1-a-1 por Google Meet.",
    allowedDestinations: ["USA", "JAPAN"],
  },
};

export function getAddOnLabel(addOn: AddOnType): string {
  return ADDON_CATALOG[addOn]?.shortLabel || addOn;
}

export function isRescheduleOnlyPlan(planTier?: PlanTier | null): boolean {
  return planTier === "Adelanto de Cita";
}

export function hasRescheduleFeature(
  app?: Pick<VisaApplication, "planTier" | "addOns"> | null
): boolean {
  if (!app) return false;
  return (
    app.planTier === "Adelanto de Cita" ||
    (Array.isArray(app.addOns) && app.addOns.includes("adelanto_cita"))
  );
}

export function hasConsularRoomFeature(
  app?: Pick<VisaApplication, "planTier" | "addOns"> | null
): boolean {
  if (!app) return true;
  if (app.planTier !== "Adelanto de Cita") return true;
  return Array.isArray(app.addOns) && app.addOns.includes("simulacro_1a1");
}

export function formatDisplayName(rawName?: string | null): string {
  if (!rawName) return "";
  const cleaned = rawName.trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function normalizeToArray<T = any>(rawField: unknown): T[] {
  if (!rawField) return [];
  if (Array.isArray(rawField)) return rawField;
  if (typeof rawField === "object") {
    return Object.values(rawField as Record<string, T>).filter(
      (item) => item !== null && typeof item === "object"
    );
  }
  return [];
}

function toIcsUtcTimestamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

export function getGoogleCalendarUrl(
  meeting: ScheduledMeetingItem,
  clientName?: string
): string {
  const start = new Date(meeting.dateTime);
  const safeStart = isNaN(start.getTime()) ? new Date() : start;
  const end = new Date(safeStart.getTime() + 45 * 60 * 1000);

  const datesParam = `${toIcsUtcTimestamp(safeStart)}/${toIcsUtcTimestamp(end)}`;
  const title = `${meeting.title} — Global Visa Consulting`;
  const details = [
    `Sesión Consular 1-a-1 con ${formatDisplayName(meeting.advisorName)}`,
    clientName ? `Titular: ${formatDisplayName(clientName)}` : "",
    meeting.meetUrl ? `Videollamada Google Meet: ${meeting.meetUrl}` : "",
    meeting.notes ? `Notas: ${meeting.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: title,
    dates: datesParam,
    details,
    location: meeting.meetUrl || "Google Meet — Sala Consular GVC",
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function downloadMeetingIcs(
  meeting: ScheduledMeetingItem,
  clientName?: string
): void {
  if (typeof window === "undefined") return;

  const start = new Date(meeting.dateTime);
  const safeStart = isNaN(start.getTime()) ? new Date() : start;
  const end = new Date(safeStart.getTime() + 45 * 60 * 1000);

  const cleanAdvisor = formatDisplayName(
    meeting.advisorName || "Especialista Legal GVC"
  );
  const cleanClient = formatDisplayName(clientName || "Titular");

  const descriptionLines = [
    `Sesión Consular 1-a-1 — Global Visa Consulting`,
    `Especialista Legal: ${cleanAdvisor}`,
    `Titular: ${cleanClient}`,
    meeting.meetUrl ? `Enlace Google Meet: ${meeting.meetUrl}` : "",
    meeting.notes ? `Notas: ${meeting.notes}` : "",
  ]
    .filter(Boolean)
    .join("\\n");

  const icsContent = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Global Visa Consulting//Sala Consular 1-a-1//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${meeting.id}@globalvisaconsulting.com`,
    `DTSTAMP:${toIcsUtcTimestamp(new Date())}`,
    `DTSTART:${toIcsUtcTimestamp(safeStart)}`,
    `DTEND:${toIcsUtcTimestamp(end)}`,
    `SUMMARY:${meeting.title} — Global Visa Consulting`,
    `DESCRIPTION:${descriptionLines}`,
    `LOCATION:${meeting.meetUrl || "Google Meet"}`,
    "STATUS:CONFIRMED",
    "BEGIN:VALARM",
    "TRIGGER:-PT30M",
    "ACTION:DISPLAY",
    "DESCRIPTION:Recordatorio: Tu sesión consular 1-a-1 inicia en 30 minutos",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const blob = new Blob([icsContent], {
    type: "text/calendar;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const slug = meeting.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

  link.href = url;
  link.setAttribute("download", `sesion-gvc-${slug || "consular"}.ics`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function getDefaultDocumentsByDestination(
  destination: DestinationCountry
): VaultDocumentItem[] {
  if (destination === "JAPAN") {
    return [
      {
        id: "doc_passport",
        title: "Pasaporte Biométrico Vigente",
        description:
          "Escaneo nítido de la hoja de datos biográficos con mínimo 6 meses de vigencia.",
        required: true,
        status: "pending",
      },
      {
        id: "doc_photo_jp",
        title: "Fotografía Consular 4.5 x 4.5 cm (Fondo Blanco)",
        description:
          "Formato oficial exigido por la Embajada del Japón (MOFA), rostro despejado.",
        required: true,
        status: "pending",
      },
      {
        id: "doc_bank_statements",
        title: "Extractos Bancarios (Últimos 3 Meses)",
        description:
          "Certificación de saldos y extractos que soporten solvencia propia para el viaje.",
        required: true,
        status: "pending",
      },
      {
        id: "doc_employment_cert",
        title: "Certificado Laboral o Cámara de Comercio",
        description:
          "Soporte de ingresos, cargo, antigüedad o matrícula mercantil vigente.",
        required: true,
        status: "pending",
      },
      {
        id: "doc_flight_hotel_reservation",
        title: "Pre-Reserva de Vuelos y Alojamiento (Para Schedule of Stay)",
        description:
          "Base para estructurar tu itinerario técnico día por día ante el consulado japonés.",
        required: false,
        status: "pending",
      },
    ];
  }

  return [
    {
      id: "doc_passport",
      title: "Pasaporte Vigente (y Anteriores con Visa si aplica)",
      description:
        "Hoja biográfica en PDF o imagen clara para extracción técnica de datos DS-160.",
      required: true,
      status: "pending",
    },
    {
      id: "doc_photo_us",
      title: "Fotografía Digital 5 x 5 cm (Fondo Blanco)",
      description:
        "Cumpliendo estándares del Departamento de Estado (sin gafas ni accesorios).",
      required: true,
      status: "pending",
    },
    {
      id: "doc_employment_ties",
      title: "Certificación Laboral, Cámara de Comercio o RUT",
      description:
        "Soporte principal de arraigo económico y actividad profesional en tu país.",
      required: true,
      status: "pending",
    },
    {
      id: "doc_financial_support",
      title: "Soportes de Solvencia (Extractos / Declaración de Renta)",
      description:
        "Respaldo documental para el día de tu entrevista consular bajo Sección 214(b).",
      required: true,
      status: "pending",
    },
  ];
}

export function getDefaultDocumentsForApplicant(
  destination: DestinationCountry,
  isMinor: boolean = false
): VaultDocumentItem[] {
  if (!isMinor) {
    return getDefaultDocumentsByDestination(destination);
  }

  return [
    {
      id: "doc_passport",
      title: "Pasaporte Biométrico Vigente del Menor",
      description:
        "Escaneo claro de la hoja de datos biográficos del menor (y visas anteriores si aplica).",
      required: true,
      status: "pending",
    },
    {
      id: destination === "JAPAN" ? "doc_photo_jp" : "doc_photo_us",
      title:
        destination === "JAPAN"
          ? "Fotografía Consular 4.5 x 4.5 cm (Fondo Blanco)"
          : "Fotografía Digital 5 x 5 cm (Fondo Blanco)",
      description:
        destination === "JAPAN"
          ? "Formato oficial exigido por la Embajada del Japón (MOFA), rostro despejado."
          : "Cumpliendo estándares del Departamento de Estado (sin gafas ni accesorios).",
      required: true,
      status: "pending",
    },
    {
      id: "doc_minor_civil_registry",
      title: "Registro Civil de Nacimiento (y Permiso si aplica)",
      description:
        "Soporte oficial de parentesco con el titular. Si viaja sin uno de los padres, incluir permiso autenticado.",
      required: true,
      status: "pending",
    },
  ];
}

export function buildCoApplicantItem(
  input: PreApprovedCoApplicant,
  destination: DestinationCountry,
  isRescheduleOnly: boolean = false
): CoApplicantItem {
  const now = new Date().toISOString();
  const cleanName = formatDisplayName(input.fullName) || "Acompañante";
  return {
    id:
      input.id ||
      `co_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    fullName: cleanName,
    relationship: input.relationship,
    isMinor: Boolean(input.isMinor),
    formData: {
      fullName: cleanName,
      ...(input.isMinor ? { currentOccupation: "Estudiante" } : {}),
    },
    documents: isRescheduleOnly
      ? []
      : getDefaultDocumentsForApplicant(destination, Boolean(input.isMinor)),
    createdAt: now,
    updatedAt: now,
  };
}

export function countFilledFormFields(fd?: SmartFormData | null): number {
  if (!fd) return 0;
  return Object.keys(fd).filter((k) => {
    const val = fd[k];
    if (typeof val === "string") return val.trim().length > 0;
    if (typeof val === "boolean" || typeof val === "number") return true;
    return false;
  }).length;
}

export function buildAuditLogEntry(
  action: string,
  details: string,
  actorName: string,
  actorRole: UserRole
): AuditLogEntry {
  return {
    id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    action,
    details,
    actorName: formatDisplayName(actorName) || actorName,
    actorRole,
    timestamp: new Date().toISOString(),
  };
}

export function calculateApplicationMetrics(app?: VisaApplication | null): {
  progressPercentage: number;
  currentStep: number;
  totalSteps: number;
  autoStatus: ApplicationStatus;
  formCompletedCount: number;
  verifiedDocsCount: number;
  uploadedDocsCount: number;
  requiredDocsTotal: number;
} {
  if (!app) {
    return {
      progressPercentage: 15,
      currentStep: 1,
      totalSteps: 4,
      autoStatus: "onboarding",
      formCompletedCount: 0,
      verifiedDocsCount: 0,
      uploadedDocsCount: 0,
      requiredDocsTotal: 4,
    };
  }

  const deliverables = normalizeToArray<any>(app.officialDeliverables);

  if (app.planTier === "Adelanto de Cita") {
    const trackingStatus = app.rescheduleTracking?.status || "validating";

    if (app.status === "approved" || app.status === "rejected") {
      return {
        progressPercentage: 100,
        currentStep: 3,
        totalSteps: 3,
        autoStatus: app.status,
        formCompletedCount: 0,
        verifiedDocsCount: 0,
        uploadedDocsCount: 0,
        requiredDocsTotal: 0,
      };
    }

    if (trackingStatus === "rescheduled" || deliverables.length > 0) {
      return {
        progressPercentage: 100,
        currentStep: 3,
        totalSteps: 3,
        autoStatus: "ready_for_consulate",
        formCompletedCount: 0,
        verifiedDocsCount: 0,
        uploadedDocsCount: 0,
        requiredDocsTotal: 0,
      };
    }

    if (trackingStatus === "monitoring") {
      return {
        progressPercentage: 65,
        currentStep: 2,
        totalSteps: 3,
        autoStatus: "legal_review",
        formCompletedCount: 0,
        verifiedDocsCount: 0,
        uploadedDocsCount: 0,
        requiredDocsTotal: 0,
      };
    }

    return {
      progressPercentage: 25,
      currentStep: 1,
      totalSteps: 3,
      autoStatus: "onboarding",
      formCompletedCount: 0,
      verifiedDocsCount: 0,
      uploadedDocsCount: 0,
      requiredDocsTotal: 0,
    };
  }

  const coApplicants = normalizeToArray<CoApplicantItem>(app.coApplicants);
  const meetings = normalizeToArray<any>(app.meetings);

  const titularDocs = normalizeToArray<any>(app.documents);
  const allDocs: any[] = [...titularDocs];
  coApplicants.forEach((co) => {
    const coDocs = normalizeToArray<any>(co.documents);
    allDocs.push(...coDocs);
  });

  const requiredDocs = allDocs.filter((d) =>
    typeof d?.required === "boolean" ? d.required : true
  );
  const totalReq = requiredDocs.length || 4;

  const uploadedReq = requiredDocs.filter(
    (d) =>
      d?.status === "uploaded" ||
      d?.status === "verified" ||
      d?.status === "approved" ||
      Boolean(d?.fileUrl || d?.url)
  ).length;

  const verifiedReq = requiredDocs.filter(
    (d) => d?.status === "verified" || d?.status === "approved"
  ).length;

  const titularFilled = countFilledFormFields(app.formData);
  let totalFilledCount = titularFilled;
  const memberRatios: number[] = [Math.min(1, titularFilled / 8)];

  coApplicants.forEach((co) => {
    const coFilled = countFilledFormFields(co.formData);
    totalFilledCount += coFilled;
    const target = co.isMinor ? 5 : 8;
    memberRatios.push(Math.min(1, coFilled / target));
  });

  const avgFormRatio =
    memberRatios.reduce((acc, r) => acc + r, 0) / memberRatios.length;

  if (app.status === "approved" || app.status === "rejected") {
    return {
      progressPercentage: 100,
      currentStep: 4,
      totalSteps: 4,
      autoStatus: app.status,
      formCompletedCount: totalFilledCount,
      verifiedDocsCount: verifiedReq,
      uploadedDocsCount: uploadedReq,
      requiredDocsTotal: totalReq,
    };
  }

  const formScore = Math.min(35, Math.round(avgFormRatio * 35));
  const uploadScore = Math.round((uploadedReq / totalReq) * 20);
  const verifyScore = Math.round((verifiedReq / totalReq) * 20);

  const hasDeliverables = deliverables.length > 0;
  const hasMeetings = meetings.length > 0;
  const completedMeeting = meetings.some(
    (m) => m?.completed || m?.status === "completed"
  );

  let consularScore = 0;
  if (hasDeliverables) consularScore += 5;
  if (hasMeetings) consularScore += 5;
  if (completedMeeting) consularScore += 5;

  const baseScore = 10;
  const rawTotal =
    baseScore + formScore + uploadScore + verifyScore + consularScore;
  const progressPercentage = Math.min(98, Math.max(15, rawTotal));

  let currentStep = 1;
  let autoStatus: ApplicationStatus = "onboarding";

  if (totalFilledCount > 0 && avgFormRatio < 0.625) {
    currentStep = 2;
    autoStatus = "form_in_progress";
  } else if (avgFormRatio >= 0.625 && verifiedReq < totalReq) {
    currentStep = 3;
    autoStatus =
      uploadedReq < totalReq ? "documents_pending" : "legal_review";
  } else if (avgFormRatio >= 0.625 && verifiedReq >= totalReq) {
    currentStep = 4;
    autoStatus = "ready_for_consulate";
  }

  return {
    progressPercentage,
    currentStep,
    totalSteps: 4,
    autoStatus,
    formCompletedCount: totalFilledCount,
    verifiedDocsCount: verifiedReq,
    uploadedDocsCount: uploadedReq,
    requiredDocsTotal: totalReq,
  };
}

/**
 * Paso 1 (pre-2FA): Crea únicamente el perfil base users/{uid} sin tocar campos 2FA.
 */
export async function ensureUserProfileInitialized(
  uid: string,
  email: string,
  fullName: string,
  destination: DestinationCountry = "USA",
  role: UserRole = "client",
  planTier: PlanTier = "Priority Pro",
  addOns: AddOnType[] = []
): Promise<void> {
  const userRef = doc(db, "users", uid);
  const userSnap = await getDoc(userRef);
  if (userSnap.exists()) return;

  const now = new Date().toISOString();
  const cleanName = formatDisplayName(fullName) || "Titular Autorizado";
  const cleanAddOns = Array.isArray(addOns) ? addOns : [];

  const newProfile: UserProfile = {
    uid,
    email: email.toLowerCase(),
    fullName: cleanName,
    role,
    destination,
    planTier,
    addOns: cleanAddOns,
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(userRef, newProfile);
}

/**
 * Paso 2 (post-2FA): Crea applications/{uid} solo cuando isTwoFactorCleared() ya es válido.
 */
export async function ensureApplicationInitialized(
  uid: string,
  email: string,
  fullName: string,
  destination: DestinationCountry = "USA",
  role: UserRole = "client",
  planTier: PlanTier = "Priority Pro",
  addOns: AddOnType[] = [],
  preApprovedCoApplicants: PreApprovedCoApplicant[] = []
): Promise<void> {
  const appRef = doc(db, "applications", uid);
  const appSnap = await getDoc(appRef);
  if (appSnap.exists()) return;

  const now = new Date().toISOString();
  const cleanName = formatDisplayName(fullName) || "Titular Autorizado";
  const cleanAddOns = Array.isArray(addOns) ? addOns : [];
  const isRescheduleOnly = planTier === "Adelanto de Cita";
  const includesReschedule =
    isRescheduleOnly || cleanAddOns.includes("adelanto_cita");

  const initializedCoApplicants: CoApplicantItem[] = Array.isArray(
    preApprovedCoApplicants
  )
    ? preApprovedCoApplicants.map((co) =>
        buildCoApplicantItem(co, destination, isRescheduleOnly)
      )
    : [];

  const addOnSummary =
    cleanAddOns.length > 0
      ? ` + Add-ons: ${cleanAddOns.map(getAddOnLabel).join(", ")}`
      : "";

  const groupSummary =
    initializedCoApplicants.length > 0
      ? ` • Grupo de ${initializedCoApplicants.length + 1} integrantes`
      : "";

  const initialAudit = buildAuditLogEntry(
    "Provisionamiento de Expediente",
    `Expediente inicializado para jurisdicción ${destination} (${planTier}${addOnSummary}${groupSummary}).`,
    cleanName,
    role
  );

  const welcomeNotif: AppNotification = {
    id: `notif_welcome_${Date.now()}`,
    recipientId: uid,
    title: isRescheduleOnly
      ? "Monitoreo de Adelanto de Cita Activado"
      : "Expediente Consular Activado",
    message: isRescheduleOnly
      ? "Bienvenido a Global Visa Consulting. Tu radar de monitoreo para adelanto de cita en EE. UU. ya está activo."
      : initializedCoApplicants.length > 0
      ? `Bienvenido a Global Visa Consulting. Tu expediente grupal (${
          initializedCoApplicants.length + 1
        } integrantes) para ${
          destination === "JAPAN" ? "Japón" : "Estados Unidos"
        } está listo.`
      : `Bienvenido a Global Visa Consulting. Tu portal seguro para ${
          destination === "JAPAN" ? "Japón" : "Estados Unidos"
        } está listo.`,
    link: "/dashboard",
    read: false,
    createdAt: now,
  };

  const newApp: VisaApplication = {
    id: uid,
    userId: uid,
    clientName: cleanName,
    clientEmail: email.toLowerCase(),
    destination,
    visaType: isRescheduleOnly
      ? "Adelanto de Cita Consular — EE. UU. (B1/B2)"
      : destination === "JAPAN"
      ? "Visa Turismo / Estancia Corta — Japón"
      : "Visa B1/B2 Turismo y Negocios — EE. UU.",
    planTier,
    addOns: cleanAddOns,
    ...(initializedCoApplicants.length > 0
      ? { coApplicants: initializedCoApplicants }
      : {}),
    ...(includesReschedule
      ? {
          rescheduleTracking: {
            status: "validating",
            updatedAt: now,
          },
        }
      : {}),
    status: "onboarding",
    currentStep: 1,
    progressPercentage: isRescheduleOnly ? 25 : 15,
    consularAttempt: 1,
    formData: {
      fullName: cleanName,
    },
    documents: isRescheduleOnly
      ? []
      : getDefaultDocumentsByDestination(destination),
    officialDeliverables: [],
    meetings: [],
    auditLogs: [initialAudit],
    notifications: [welcomeNotif],
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(appRef, newApp);
}

export async function initializeUserAndApplication(
  uid: string,
  email: string,
  fullName: string,
  destination: DestinationCountry = "USA",
  role: UserRole = "client",
  planTier: PlanTier = "Priority Pro",
  addOns: AddOnType[] = [],
  preApprovedCoApplicants: PreApprovedCoApplicant[] = []
): Promise<void> {
  await ensureUserProfileInitialized(
    uid,
    email,
    fullName,
    destination,
    role,
    planTier,
    addOns
  );
  await ensureApplicationInitialized(
    uid,
    email,
    fullName,
    destination,
    role,
    planTier,
    addOns,
    preApprovedCoApplicants
  );
}

export async function sendInternalNotification(
  recipientUid: string,
  title: string,
  message: string,
  link: string = "/dashboard"
): Promise<void> {
  try {
    const safeLink =
      link && link.startsWith("/dashboard") ? link : "/dashboard";
    const notifId = `notif_${Date.now()}_${Math.random()
      .toString(36)
      .substring(2, 6)}`;
    const newNotif: AppNotification = {
      id: notifId,
      recipientId: recipientUid,
      title,
      message,
      link: safeLink,
      read: false,
      createdAt: new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, "notifications", notifId), newNotif);
    } catch {}

    if (recipientUid !== "STAFF" && auth.currentUser?.uid !== recipientUid) {
      try {
        const appRef = doc(db, "applications", recipientUid);
        const snap = await getDoc(appRef);
        if (snap.exists()) {
          const appData = snap.data() as VisaApplication;
          const currentList = normalizeToArray<AppNotification>(
            appData.notifications
          );
          await updateDoc(appRef, {
            notifications: [newNotif, ...currentList].slice(0, 25),
          });
        }
      } catch {}
    }
  } catch {}
}

export async function recordSystemLog(params: {
  category: SystemLogCategory;
  eventType: string;
  outcome: SystemLogOutcome;
  actorEmail: string;
  actorName?: string;
  actorRole?: UserRole | "anonymous";
  targetResource?: string;
  details: string;
  metadata?: string;
}): Promise<void> {
  try {
    // Las reglas Zero-Trust solo admiten logs de sesiones autenticadas vinculadas al propio email
    const currentEmail = auth.currentUser?.email?.trim().toLowerCase();
    if (!currentEmail) return;

    const logId = `syslog_${Date.now()}_${Math.random()
      .toString(36)
      .substring(2, 7)}`;
    const entry: SystemLogEntry = {
      id: logId,
      timestamp: new Date().toISOString(),
      category: params.category,
      eventType: (params.eventType || "Evento").slice(0, 115),
      outcome: params.outcome,
      actorEmail: currentEmail,
      actorName: params.actorName
        ? formatDisplayName(params.actorName)
        : currentEmail,
      actorRole: params.actorRole || "client",
      targetResource: (params.targetResource || "Sistema Global").slice(0, 120),
      details: (params.details || "").slice(0, 580),
      ...(params.metadata ? { metadata: params.metadata.slice(0, 300) } : {}),
    };

    await setDoc(doc(db, "system_logs", logId), entry);
  } catch {}
}

async function resolveAuthenticatedUser(timeoutMs = 2500): Promise<User | null> {
  if (auth.currentUser) return auth.currentUser;

  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        unsub();
        resolve(auth.currentUser);
      }
    }, timeoutMs);

    const unsub = onAuthStateChanged(auth, (u) => {
      if (u && !settled) {
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(u);
      }
    });
  });
}

async function getBearerAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const currentUser = await resolveAuthenticatedUser();
  if (currentUser) {
    try {
      const idToken = await currentUser.getIdToken();
      headers["Authorization"] = `Bearer ${idToken}`;
    } catch {
      try {
        const refreshedToken = await currentUser.getIdToken(true);
        headers["Authorization"] = `Bearer ${refreshedToken}`;
      } catch {}
    }
  }
  return headers;
}

export async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  clientName: string;
  title: string;
  message: string;
  ctaLabel?: string;
  ctaUrl?: string;
  actorEmail?: string;
  actorName?: string;
  actorRole?: UserRole;
}): Promise<{ ok: boolean; simulated?: boolean }> {
  try {
    const appOrigin =
      typeof window !== "undefined"
        ? window.location.origin
        : "https://globalvisaconsult.com";

    const headers = await getBearerAuthHeaders();
    let ok = false;
    let simulated = false;

    try {
      const response = await fetch("/api/notifications/email", {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "SEND_EMAIL",
          ...params,
          ctaUrl: params.ctaUrl
            ? params.ctaUrl.startsWith("http")
              ? params.ctaUrl
              : `${appOrigin}${params.ctaUrl}`
            : `${appOrigin}/dashboard`,
        }),
      });
      if (response.ok) {
        const data = await response.json();
        ok = Boolean(data.ok);
        simulated = Boolean(data.simulated);
      }
    } catch {
      simulated = true;
    }

    await recordSystemLog({
      category: "CASE_TRACEABILITY",
      eventType: `Correo Transaccional: ${params.title}`,
      outcome: ok ? "SUCCESS" : "WARNING",
      actorEmail: params.actorEmail || auth.currentUser?.email || "",
      actorName: params.actorName || "Motor Transaccional",
      actorRole: params.actorRole || "admin",
      targetResource: params.to,
      details: `${params.subject} (${
        !ok ? "Notificación registrada en SIEM" : "Enviado vía SMTP/Resend"
      }).`,
    });

    return { ok, simulated };
  } catch {
    return { ok: false, simulated: true };
  }
}

export async function requestServerTwoFactorOtp(params: {
  email: string;
  fullName: string;
  role: UserRole;
}): Promise<{
  ok: boolean;
  otpChallengeToken?: string;
  devOtpPreview?: string;
  error?: string;
}> {
  try {
    const headers = await getBearerAuthHeaders();
    const res = await fetch("/api/notifications/email", {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "SEND_OTP",
        to: params.email,
        clientName: params.fullName,
      }),
    });

    const data = await res.json();

    await recordSystemLog({
      category: "SECURITY_AUTH",
      eventType: "Despacho de Desafío 2FA Criptográfico (Server-Side OTP)",
      outcome: data.ok ? "INFO" : "WARNING",
      actorEmail: params.email,
      actorName: params.fullName,
      actorRole: params.role,
      targetResource: "Motor HMAC-SHA256 2FA",
      details: data.ok
        ? "El servidor generó un código OTP de 6 dígitos con firma HMAC y lo envió al correo del titular."
        : data.error || "Fallo al despachar el código OTP 2FA.",
    });

    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || "No se pudo enviar el código de verificación.",
      };
    }

    return {
      ok: true,
      otpChallengeToken: data.otpChallengeToken,
      devOtpPreview: data.devOtpPreview,
    };
  } catch {
    return {
      ok: false,
      error: "Error de conexión al generar el código de verificación.",
    };
  }
}

export async function verifyServerTwoFactorOtp(params: {
  otpGuess: string;
  otpChallengeToken: string;
}): Promise<{ ok: boolean; twoFactorProof?: string; error?: string }> {
  try {
    const headers = await getBearerAuthHeaders();
    const res = await fetch("/api/notifications/email", {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "VERIFY_OTP",
        to: auth.currentUser?.email || "",
        otpGuess: params.otpGuess,
        otpChallengeToken: params.otpChallengeToken,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.verified || !data.twoFactorProof) {
      return {
        ok: false,
        error: data.error || "Código de verificación inválido o expirado.",
      };
    }

    return {
      ok: true,
      twoFactorProof: data.twoFactorProof,
    };
  } catch {
    return {
      ok: false,
      error: "Error de red verificando el segundo factor.",
    };
  }
}

export async function confirmServerGoogleSession(): Promise<{
  ok: boolean;
  twoFactorProof?: string;
  error?: string;
}> {
  try {
    const headers = await getBearerAuthHeaders();
    const res = await fetch("/api/notifications/email", {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "confirm_google_session",
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.verified || !data.twoFactorProof) {
      return {
        ok: false,
        error: data.error || "No se pudo confirmar la sesión de Google.",
      };
    }

    return {
      ok: true,
      twoFactorProof: data.twoFactorProof,
    };
  } catch {
    return {
      ok: false,
      error: "Error de red confirmando la sesión segura.",
    };
  }
}

export async function revokeServerTwoFactorSession(): Promise<void> {
  try {
    const headers = await getBearerAuthHeaders();
    await fetch("/api/notifications/email", {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "revoke_2fa_session",
      }),
    });
  } catch {}
}