// app/dashboard/page.tsx
"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { DashboardLayout } from "@/components/dashboard/DashboardLayout";
import { useAuth } from "@/context/AuthContext";
import { db } from "@/lib/firebase/config";
import { collection, doc, getDoc, getDocs, updateDoc } from "firebase/firestore";
import {
  calculateApplicationMetrics,
  countFilledFormFields,
  formatDisplayName,
  getAddOnLabel,
  getDefaultDocumentsByDestination,
  getDefaultDocumentsForApplicant,
  hasConsularRoomFeature,
  hasRescheduleFeature,
  isRescheduleOnlyPlan,
} from "@/lib/firebase/db";
import { getWhatsAppUrl } from "@/lib/constants";
import { CoApplicantItem, UserProfile, VaultDocumentItem } from "@/types/visa";
import {
  FileText,
  FolderLock,
  Award,
  CheckCircle2,
  Clock,
  ArrowRight,
  ArrowUpRight,
  Sparkles,
  UserCheck,
  Download,
  Calendar,
  CalendarClock,
  ShieldCheck,
  Video,
  ExternalLink,
  FileCheck2,
  Save,
  Radio,
  Users,
} from "lucide-react";

export default function ClientDashboardHomePage() {
  const { user, profile, application } = useAuth();
  const isJapan = application?.destination === "JAPAN";
  const metrics = calculateApplicationMetrics(application);

  const activePlanTier =
    application?.planTier || profile?.planTier || "Priority Pro";
  const activeAddOns = Array.isArray(application?.addOns)
    ? application.addOns
    : Array.isArray(profile?.addOns)
    ? profile.addOns
    : [];

  const coApplicants: CoApplicantItem[] = Array.isArray(
    application?.coApplicants
  )
    ? application.coApplicants
    : [];
  const totalGroupMembers = coApplicants.length + 1;
  const isGroupApplication = coApplicants.length > 0;

  const isRescheduleOnly = isRescheduleOnlyPlan(activePlanTier);
  const showRescheduleModule = hasRescheduleFeature({
    planTier: activePlanTier,
    addOns: activeAddOns,
  });
  const canAccessConsularRoom = hasConsularRoomFeature({
    planTier: activePlanTier,
    addOns: activeAddOns,
  });

  const [advisorAvatar, setAdvisorAvatar] = useState<string>("");
  const [nowTime, setNowTime] = useState<number>(0);

  const [availabilityNotes, setAvailabilityNotes] = useState<string>("");
  const [savingAvailability, setSavingAvailability] = useState<boolean>(false);
  const [availabilityFeedback, setAvailabilityFeedback] = useState<string>("");

  useEffect(() => {
    setNowTime(Date.now());
  }, []);

  useEffect(() => {
    setAvailabilityNotes(
      application?.rescheduleTracking?.clientAvailabilityNotes || ""
    );
  }, [application?.rescheduleTracking?.clientAvailabilityNotes]);

  const clientName = formatDisplayName(
    application?.formData?.fullName ||
      profile?.fullName ||
      user?.displayName ||
      "Titular"
  );

  const assignedAdvisorName = formatDisplayName(
    application?.assignedAdvisorName ||
      (profile?.role === "admin" || profile?.role === "advisor"
        ? profile.fullName
        : "")
  );

  useEffect(() => {
    const loadAdvisorPhoto = async () => {
      if (application?.assignedAdvisorPhotoUrl) {
        setAdvisorAvatar(application.assignedAdvisorPhotoUrl);
        return;
      }

      if (application?.assignedAdvisorId) {
        try {
          const snap = await getDoc(
            doc(db, "users", application.assignedAdvisorId)
          );
          if (snap.exists()) {
            const data = snap.data() as UserProfile;
            setAdvisorAvatar(data.photoUrl || data.photoURL || "");
            return;
          }
        } catch {}
      }

      if (
        (profile?.role === "admin" || profile?.role === "advisor") &&
        (profile.photoUrl || profile.photoURL || user?.photoURL)
      ) {
        setAdvisorAvatar(
          profile.photoUrl || profile.photoURL || user?.photoURL || ""
        );
        return;
      }

      if (assignedAdvisorName) {
        try {
          const snap = await getDocs(collection(db, "users"));
          snap.forEach((d) => {
            const u = d.data() as UserProfile;
            if (
              formatDisplayName(u.fullName).toLowerCase() ===
                assignedAdvisorName.toLowerCase() &&
              (u.photoUrl || u.photoURL)
            ) {
              setAdvisorAvatar(u.photoUrl || u.photoURL || "");
            }
          });
        } catch {}
      }
    };

    loadAdvisorPhoto();
  }, [
    application?.assignedAdvisorId,
    application?.assignedAdvisorPhotoUrl,
    assignedAdvisorName,
    profile,
    user,
  ]);

  const handleSaveAvailability = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!application?.id) return;
    setSavingAvailability(true);
    setAvailabilityFeedback("");
    try {
      const now = new Date().toISOString();
      await updateDoc(doc(db, "applications", application.id), {
        rescheduleTracking: {
          ...(application.rescheduleTracking || {}),
          status: application.rescheduleTracking?.status || "validating",
          clientAvailabilityNotes: availabilityNotes.trim(),
          updatedAt: now,
        },
        updatedAt: now,
      });
      setAvailabilityFeedback("Preferencias de disponibilidad guardadas.");
      setTimeout(() => setAvailabilityFeedback(""), 4000);
    } catch {
      setAvailabilityFeedback("No se pudieron guardar tus preferencias.");
    } finally {
      setSavingAvailability(false);
    }
  };

  const tracking = application?.rescheduleTracking;
  const trackingStatus = tracking?.status || "validating";
  const isRescheduled = trackingStatus === "rescheduled";
  const isMonitoring = trackingStatus === "monitoring";

  const rescheduleSteps = [
    {
      num: 1,
      title: "Validación de Acceso",
      desc: "Verificación de tu cita actual, credenciales y ventana objetivo.",
    },
    {
      num: 2,
      title: "Monitoreo Activo",
      desc: "Rastreo continuo de cupos tempranos en la Embajada de EE. UU.",
    },
    {
      num: 3,
      title: "Cita Reprogramada",
      desc: "Confirmación asegurada y emisión de tu nuevo comprobante oficial.",
    },
  ];

  const steps = [
    {
      num: 1,
      title: "Provisionamiento & Diagnóstico",
      desc: `Expediente activado para ${
        isJapan ? "Japón (MOFA)" : "Estados Unidos (B1/B2)"
      }.`,
      href: "/dashboard/perfil",
    },
    {
      num: 2,
      title: isJapan
        ? "Formulario MOFA & Itinerario"
        : "Formulario Inteligente DS-160",
      desc: isGroupApplication
        ? `${metrics.formCompletedCount} campos completados entre ${totalGroupMembers} integrantes.`
        : `${metrics.formCompletedCount} campos estratégicos completados en español.`,
      href: "/dashboard/formulario",
    },
    {
      num: 3,
      title: "Bóveda Criptográfica PII",
      desc: `${metrics.verifiedDocsCount} de ${metrics.requiredDocsTotal} soportes verificados por tu especialista.`,
      href: "/dashboard/boveda",
    },
    {
      num: 4,
      title: "Sala Consular & Entregables",
      desc: isJapan
        ? "Emisión de carpeta física y Schedule of Stay oficial."
        : "Confirmación CEAC DS-160 y simulacro 1-a-1 en Google Meet.",
      href: "/dashboard/sala-entrenamiento",
    },
  ];

  const deliverables = Array.isArray(application?.officialDeliverables)
    ? application.officialDeliverables
    : [];

  const rawMeetings = Array.isArray(application?.meetings)
    ? application.meetings
    : [];

  const upcomingMeetings = rawMeetings.filter((m) => {
    if (m.completed) return false;
    if (!nowTime) return true;
    const meetingDate = new Date(m.dateTime).getTime();
    return !isNaN(meetingDate) && meetingDate >= nowTime;
  });

  const getDocsProgress = (docs?: VaultDocumentItem[]) => {
    const list = Array.isArray(docs) ? docs : [];
    const req = list.filter((d) => d.required);
    const total = req.length || list.length;
    const uploaded = req.filter(
      (d) =>
        d.status === "uploaded" ||
        d.status === "verified" ||
        Boolean(d.fileUrl)
    ).length;
    const verified = req.filter((d) => d.status === "verified").length;
    const rejected = list.filter((d) => d.status === "rejected").length;
    return { total, uploaded, verified, rejected };
  };

  const titularDocsForSummary =
    Array.isArray(application?.documents) && application.documents.length > 0
      ? application.documents
      : getDefaultDocumentsByDestination(application?.destination || "USA");

  const renderBeforeAfterCard = () => (
    <div className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-brand-platinum pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-red/10 text-brand-red">
            <CalendarClock className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-display text-base sm:text-lg font-bold text-brand-charcoal">
              Radar de Cita Consular — Antes vs. Después
            </h3>
            <p className="text-xs text-brand-charcoal/70">
              Seguimiento en vivo de la reprogramación prioritaria en Embajada EE. UU.
            </p>
          </div>
        </div>

        <span
          className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[11px] font-bold uppercase self-start sm:self-auto ${
            isRescheduled
              ? "bg-emerald-500/15 text-emerald-800 border border-emerald-500/30"
              : isMonitoring
              ? "bg-brand-red/10 text-brand-red border border-brand-red/25"
              : "bg-amber-500/15 text-amber-900 border border-amber-500/30"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isRescheduled
                ? "bg-emerald-500"
                : isMonitoring
                ? "bg-brand-red animate-ping"
                : "bg-amber-500"
            }`}
          />
          <span>
            {isRescheduled
              ? "Nueva Cita Asegurada"
              : isMonitoring
              ? "Monitoreo Activo"
              : "Validando Acceso"}
          </span>
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div
          className={`rounded-2xl p-6 border transition-all space-y-2 ${
            isRescheduled
              ? "bg-brand-platinum/30 border-brand-charcoal/10 opacity-70"
              : "bg-brand-platinum/50 border-brand-charcoal/15"
          }`}
        >
          <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-brand-charcoal/60 block">
            CITA ORIGINAL (ANTES)
          </span>
          <p
            className={`font-display text-xl sm:text-2xl font-bold text-brand-charcoal ${
              isRescheduled ? "line-through decoration-brand-red/60" : ""
            }`}
          >
            {tracking?.originalDate || "Pendiente por registrar"}
          </p>
          <p className="text-xs text-brand-charcoal/65">
            Fecha inicial asignada en el sistema oficial de citas (CAS / Embajada).
          </p>
        </div>

        <div
          className={`rounded-2xl p-6 border-2 space-y-2 ${
            isRescheduled
              ? "bg-emerald-500/[0.06] border-emerald-500/40"
              : "bg-brand-charcoal text-white border-brand-charcoal"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`font-mono text-[10px] font-bold uppercase tracking-wider ${
                isRescheduled ? "text-emerald-700" : "text-brand-red"
              }`}
            >
              {isRescheduled
                ? "NUEVA CITA CONFIRMADA (DESPUÉS)"
                : "VENTANA OBJETIVO DE BÚSQUEDA"}
            </span>
            {isRescheduled && tracking?.monthsSaved && (
              <span className="rounded-full bg-emerald-600 px-3 py-0.5 text-[10px] font-bold text-white uppercase">
                {tracking.monthsSaved}
              </span>
            )}
          </div>

          <p
            className={`font-display text-xl sm:text-2xl font-bold ${
              isRescheduled ? "text-emerald-900" : "text-white"
            }`}
          >
            {isRescheduled
              ? tracking?.newConfirmedDate || "Confirmada — Revisa tu entregable"
              : tracking?.targetWindow || "Buscando cupo más cercano disponible"}
          </p>

          <p
            className={`text-xs ${
              isRescheduled ? "text-emerald-800/80" : "text-white/70"
            }`}
          >
            {isRescheduled
              ? "Descarga tu nueva hoja de confirmación oficial en la sección de entregables."
              : "Nuestro equipo te notificará de inmediato apenas aseguremos una fecha dentro de tu disponibilidad."}
          </p>
        </div>
      </div>

      <form
        onSubmit={handleSaveAvailability}
        className="rounded-2xl bg-brand-platinum/35 border border-brand-charcoal/10 p-4 sm:p-5 space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <label
              htmlFor="availability-notes"
              className="block text-xs font-bold text-brand-charcoal"
            >
              Tus Preferencias de Disponibilidad (Viaje a Bogotá)
            </label>
            <p className="text-[11px] text-brand-charcoal/65">
              Indícanos a partir de qué fecha puedes asistir o qué días NO tienes disponibilidad.
            </p>
          </div>
          {availabilityFeedback && (
            <span className="text-[11px] font-bold text-emerald-700">
              {availabilityFeedback}
            </span>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <input
            id="availability-notes"
            type="text"
            value={availabilityNotes}
            onChange={(e) => setAvailabilityNotes(e.target.value)}
            placeholder="Ej. Disponible desde marzo 2027. No puedo viajar del 10 al 18 de abril."
            className="h-11 flex-1 rounded-xl bg-brand-white border border-brand-charcoal/15 px-3.5 text-xs text-brand-charcoal placeholder:text-brand-charcoal/45 focus:border-brand-red focus:outline-none"
          />
          <button
            type="submit"
            disabled={savingAvailability}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand-charcoal hover:bg-brand-red px-5 h-11 text-xs font-bold text-white disabled:opacity-50 transition-colors shrink-0 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{savingAvailability ? "Guardando..." : "Guardar"}</span>
          </button>
        </div>
      </form>
    </div>
  );

  return (
    <DashboardLayout>
      <div className="space-y-8 font-sans">
        {/* BANNER PRINCIPAL */}
        <div className="rounded-3xl bg-brand-charcoal text-brand-white p-6 sm:p-8 border border-white/10 shadow-lg space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-2 rounded-full bg-brand-red/20 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-brand-red">
                  {isRescheduleOnly ? (
                    <>
                      <Radio className="h-3.5 w-3.5" />
                      <span>MONITOREO PRIORITARIO • 🇺🇸 ADELANTO DE CITA</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>
                        EXPEDIENTE OFICIAL •{" "}
                        {isJapan
                          ? "🇯🇵 JAPÓN (MOFA)"
                          : "🇺🇸 ESTADOS UNIDOS (B1/B2)"}
                      </span>
                    </>
                  )}
                </div>

                {isGroupApplication && (
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-white/10 border border-white/15 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-white">
                    <Users className="h-3.5 w-3.5 text-brand-red" />
                    <span>
                      {totalGroupMembers === 2
                        ? "Pareja • 2 Integrantes"
                        : `Grupo Familiar • ${totalGroupMembers} Integrantes`}
                    </span>
                  </div>
                )}
              </div>

              <div className="space-y-1 pt-0.5">
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight">
                  Hola, {clientName}
                </h2>
                <p className="text-sm sm:text-base font-medium text-white/80">
                  {isRescheduleOnly
                    ? "Monitoreamos en tiempo real la disponibilidad para adelantar tu cita consular."
                    : isGroupApplication
                    ? "Así avanza la solicitud grupal de tu familia en tiempo real."
                    : "Así avanza tu solicitud consular en tiempo real."}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-white/70 pt-1">
                <span>
                  Plan contratado:{" "}
                  <strong className="text-white">{activePlanTier}</strong>
                </span>
                {activeAddOns.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeAddOns.map((addon) => (
                      <span
                        key={addon}
                        className="inline-flex items-center gap-1.5 rounded-full bg-white/10 border border-white/15 px-2.5 py-0.5 text-[10px] font-bold text-white"
                      >
                        {addon === "adelanto_cita" ? (
                          <CalendarClock className="h-3 w-3 text-brand-red shrink-0" />
                        ) : (
                          <Video className="h-3 w-3 text-brand-red shrink-0" />
                        )}
                        <span>{getAddOnLabel(addon)}</span>
                      </span>
                    ))}
                  </div>
                )}
                <span>
                  • Asesor asignado:{" "}
                  <strong className="text-emerald-400">
                    {assignedAdvisorName || "Pendiente de asignación"}
                  </strong>
                </span>
              </div>
            </div>

            <div className="w-full lg:w-72 rounded-2xl bg-white/5 border border-white/10 p-5 space-y-2.5 shrink-0">
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="text-white/80">
                  {isRescheduleOnly
                    ? "Avance del Adelanto"
                    : isGroupApplication
                    ? "Progreso del Grupo"
                    : "Progreso General"}
                </span>
                <span className="font-display text-xl text-brand-red">
                  {metrics.progressPercentage}%
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-brand-red transition-all duration-500"
                  style={{ width: `${metrics.progressPercentage}%` }}
                />
              </div>
              <p className="text-[11px] text-white/65 flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span>
                  Etapa {metrics.currentStep} de {metrics.totalSteps} •{" "}
                  <strong className="uppercase text-white">
                    {isRescheduleOnly
                      ? isRescheduled
                        ? "Reprogramada"
                        : isMonitoring
                        ? "Monitoreando"
                        : "Validando"
                      : metrics.autoStatus}
                  </strong>
                </span>
              </p>
            </div>
          </div>

          {isRescheduleOnly ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
              {rescheduleSteps.map((st) => {
                const isCompleted =
                  metrics.currentStep > st.num ||
                  (st.num === 3 && isRescheduled);
                const isCurrent =
                  metrics.currentStep === st.num && !isCompleted;
                return (
                  <div
                    key={st.num}
                    className={`rounded-2xl p-4 border transition-all flex flex-col justify-between gap-3 ${
                      isCurrent
                        ? "bg-brand-red text-white border-brand-red shadow-md"
                        : isCompleted
                        ? "bg-white/10 text-white border-emerald-400/40"
                        : "bg-white/[0.04] text-white/70 border-white/10"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] font-extrabold uppercase">
                        ETAPA 0{st.num}
                      </span>
                      {isCompleted ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      ) : isCurrent && st.num === 2 ? (
                        <span className="relative flex h-2.5 w-2.5">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-white" />
                        </span>
                      ) : (
                        <Clock className="h-4 w-4 opacity-75" />
                      )}
                    </div>
                    <div>
                      <p className="font-display text-xs font-bold">
                        {st.title}
                      </p>
                      <p className="text-[11px] opacity-80 mt-0.5 leading-snug">
                        {st.desc}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
              {steps.map((st) => {
                const isCompleted = metrics.currentStep > st.num;
                const isCurrent = metrics.currentStep === st.num;
                return (
                  <Link
                    key={st.num}
                    href={st.href}
                    className={`rounded-2xl p-4 border transition-all flex flex-col justify-between gap-3 cursor-pointer ${
                      isCurrent
                        ? "bg-brand-red text-white border-brand-red shadow-md"
                        : isCompleted
                        ? "bg-white/10 text-white border-emerald-400/40 hover:bg-white/15"
                        : "bg-white/[0.04] text-white/70 border-white/10 hover:bg-white/10"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] font-extrabold uppercase">
                        PASO 0{st.num}
                      </span>
                      {isCompleted ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <Clock className="h-4 w-4 opacity-75" />
                      )}
                    </div>
                    <div>
                      <p className="font-display text-xs font-bold">
                        {st.title}
                      </p>
                      <p className="text-[11px] opacity-80 mt-0.5 leading-snug">
                        {st.desc}
                      </p>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>

        {/* RESUMEN DE INTEGRANTES DEL GRUPO (SOLO PARA PAREJAS / FAMILIAS) */}
        {isGroupApplication && !isRescheduleOnly && (
          <div className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 shadow-2xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-brand-platinum pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                  <Users className="h-4 w-4 text-brand-red" />
                </div>
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-brand-charcoal">
                    Integrantes del Expediente ({totalGroupMembers})
                  </h3>
                  <p className="text-[11px] text-brand-charcoal/65">
                    Gestiona el formulario y los documentos de cada persona desde un solo acceso.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 text-xs font-bold">
                <Link
                  href="/dashboard/formulario"
                  className="text-brand-red hover:underline"
                >
                  Ir a Formularios →
                </Link>
                <Link
                  href="/dashboard/boveda"
                  className="text-brand-charcoal hover:text-brand-red hover:underline"
                >
                  Ir a Bóveda →
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {(() => {
                const titularFilled = countFilledFormFields(
                  application?.formData
                );
                const titularDocs = getDocsProgress(titularDocsForSummary);
                return (
                  <div className="rounded-2xl bg-brand-platinum/35 border border-brand-charcoal/10 p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-brand-charcoal truncate">
                        {clientName}
                      </p>
                      <span className="rounded-full bg-brand-charcoal px-2.5 py-0.5 text-[10px] font-bold text-white uppercase shrink-0">
                        Titular
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-brand-charcoal/70 pt-1 border-t border-brand-charcoal/10">
                      <span>Formulario: {titularFilled} campos</span>
                      <span>
                        Docs: {titularDocs.uploaded}/{titularDocs.total}
                      </span>
                    </div>
                  </div>
                );
              })()}

              {coApplicants.map((co) => {
                const coFilled = countFilledFormFields(co.formData);
                const coDocsList =
                  Array.isArray(co.documents) && co.documents.length > 0
                    ? co.documents
                    : getDefaultDocumentsForApplicant(
                        application?.destination || "USA",
                        co.isMinor
                      );
                const coDocs = getDocsProgress(coDocsList);
                return (
                  <div
                    key={co.id}
                    className="rounded-2xl bg-brand-platinum/35 border border-brand-charcoal/10 p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-brand-charcoal truncate">
                        {formatDisplayName(co.fullName)}
                      </p>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="rounded-full bg-brand-white border border-brand-charcoal/15 px-2 py-0.5 text-[10px] font-bold text-brand-charcoal">
                          {co.relationship}
                        </span>
                        {co.isMinor && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                            Menor
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-brand-charcoal/70 pt-1 border-t border-brand-charcoal/10">
                      <span>Formulario: {coFilled} campos</span>
                      <span
                        className={
                          coDocs.rejected > 0 ? "text-brand-red font-bold" : ""
                        }
                      >
                        Docs: {coDocs.uploaded}/{coDocs.total}
                        {coDocs.rejected > 0 ? " (Ajuste)" : ""}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* MÓDULO RADAR ANTES VS DESPUÉS */}
        {showRescheduleModule && renderBeforeAfterCard()}

        {/* TARJETAS DE ACCIÓN RÁPIDA (SOLO PARA TRÁMITES COMPLETOS) */}
        {!isRescheduleOnly && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <Link
              href="/dashboard/formulario"
              className="group rounded-3xl bg-brand-white border-2 border-brand-charcoal/12 hover:border-brand-red p-6 shadow-2xs flex flex-col justify-between gap-5 transition-all cursor-pointer"
            >
              <div className="space-y-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-charcoal group-hover:bg-brand-red text-white transition-colors">
                  <FileText className="h-5 w-5" />
                </div>
                <h3 className="font-display text-lg font-bold text-brand-charcoal">
                  Formulario Inteligente
                </h3>
                <p className="text-xs text-brand-charcoal/75 leading-relaxed">
                  {isJapan
                    ? "Completa en español tus datos de viaje y alojamiento para estructurar tu formulario MOFA y Schedule of Stay."
                    : "Diligencia en español tu información personal, laboral y de viaje para la radicación técnica de tu DS-160."}
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-red">
                <span>
                  Abrir Formulario ({metrics.formCompletedCount} campos)
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </div>
            </Link>

            <Link
              href="/dashboard/boveda"
              className="group rounded-3xl bg-brand-white border-2 border-brand-charcoal/12 hover:border-brand-red p-6 shadow-2xs flex flex-col justify-between gap-5 transition-all cursor-pointer"
            >
              <div className="space-y-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-charcoal group-hover:bg-brand-red text-white transition-colors">
                  <FolderLock className="h-5 w-5" />
                </div>
                <h3 className="font-display text-lg font-bold text-brand-charcoal">
                  Bóveda de Documentos
                </h3>
                <p className="text-xs text-brand-charcoal/75 leading-relaxed">
                  Sube tu pasaporte, foto consular y soportes financieros con
                  cifrado Zero-Trust y purga automática de metadatos GPS.
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-red">
                <span>
                  Gestionar Soportes ({metrics.uploadedDocsCount}/
                  {metrics.requiredDocsTotal})
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </div>
            </Link>

            <Link
              href="/dashboard/sala-entrenamiento"
              className="group rounded-3xl bg-brand-white border-2 border-brand-charcoal/12 hover:border-brand-red p-6 shadow-2xs flex flex-col justify-between gap-5 transition-all cursor-pointer"
            >
              <div className="space-y-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-charcoal group-hover:bg-brand-red text-white transition-colors">
                  <Award className="h-5 w-5" />
                </div>
                <h3 className="font-display text-lg font-bold text-brand-charcoal">
                  Sala Consular 1-a-1
                </h3>
                <p className="text-xs text-brand-charcoal/75 leading-relaxed">
                  Accede a tus sesiones programadas en Google Meet con tu
                  especialista y estudia las guías estratégicas de tu ruta.
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-red">
                <span>
                  Ir a la Sala Consular ({upcomingMeetings.length} próximas)
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </div>
            </Link>
          </div>
        )}

        {/* RESUMEN DE ENTREGABLES OFICIALES Y ASESORÍA TITULAR */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* ENTREGABLES OFICIALES */}
          <div className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 shadow-2xs space-y-4">
            <div className="flex items-center justify-between border-b border-brand-platinum pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-red/10 text-brand-red">
                  <FileCheck2 className="h-4 w-4" />
                </div>
                <h3 className="font-display text-sm font-bold text-brand-charcoal">
                  {isRescheduleOnly
                    ? `Confirmación Oficial de Cita (${deliverables.length})`
                    : `Entregables Oficiales Listos (${deliverables.length})`}
                </h3>
              </div>
              <Link
                href="/dashboard/perfil"
                className="text-xs font-bold text-brand-red hover:underline"
              >
                Ver todos →
              </Link>
            </div>

            {deliverables.length === 0 ? (
              <div className="rounded-2xl bg-brand-platinum/30 p-6 text-center space-y-1">
                <p className="text-xs font-bold text-brand-charcoal">
                  {isRescheduleOnly
                    ? "Tu nueva confirmación aparecerá aquí"
                    : "Sin entregables oficiales emitidos aún"}
                </p>
                <p className="text-[11px] text-brand-charcoal/70">
                  {isRescheduleOnly
                    ? "Apenas aseguremos tu nueva fecha temprana, subiremos el comprobante oficial en PDF para descarga inmediata."
                    : "Tus documentos oficiales aparecerán aquí tan pronto tu especialista los emita."}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {deliverables.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between gap-3 rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10 transition-all hover:border-brand-charcoal/20"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                        <FileText className="h-4 w-4 text-brand-red" />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="text-xs font-bold text-brand-charcoal truncate">
                            {d.label}
                          </p>
                          {d.applicantName && (
                            <span className="rounded-full bg-brand-charcoal px-2 py-0.5 text-[9px] font-bold text-white uppercase shrink-0">
                              {d.applicantName}
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-brand-charcoal/60 truncate">
                          {d.fileName || "Documento oficial"} • Emitido por{" "}
                          {formatDisplayName(d.uploadedBy || "Especialista")}
                        </p>
                      </div>
                    </div>

                    <a
                      href={d.fileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      download
                      className="inline-flex items-center gap-1.5 rounded-full bg-brand-red hover:bg-brand-red/90 px-4 py-2 text-xs font-bold text-white transition-all shrink-0 shadow-sm"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Descargar</span>
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ASESORÍA TITULAR & PRÓXIMAS REUNIONES */}
          <div className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 shadow-2xs space-y-4">
            <div className="flex items-center justify-between border-b border-brand-platinum pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-charcoal/10 text-brand-charcoal">
                  <Calendar className="h-4 w-4" />
                </div>
                <h3 className="font-display text-sm font-bold text-brand-charcoal">
                  {canAccessConsularRoom
                    ? `Asesoría Titular & Próximas Reuniones (${upcomingMeetings.length})`
                    : "Especialista Asignado"}
                </h3>
              </div>
              {canAccessConsularRoom && (
                <Link
                  href="/dashboard/sala-entrenamiento"
                  className="text-xs font-bold text-brand-red hover:underline"
                >
                  Ir a Sala Consular →
                </Link>
              )}
            </div>

            <div className="flex items-center justify-between rounded-2xl bg-brand-platinum/40 p-4 border border-brand-charcoal/10">
              <div className="flex items-center gap-3.5">
                <div className="relative shrink-0">
                  {advisorAvatar ? (
                    <img
                      src={advisorAvatar}
                      alt={assignedAdvisorName || "Asesor"}
                      width={44}
                      height={44}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-11 w-11 rounded-xl object-cover border border-brand-charcoal/15 shadow-2xs"
                    />
                  ) : (
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-charcoal text-white font-display text-sm font-bold">
                      {assignedAdvisorName ? (
                        assignedAdvisorName.charAt(0).toUpperCase()
                      ) : (
                        <UserCheck className="h-5 w-5" />
                      )}
                    </div>
                  )}
                  {assignedAdvisorName && (
                    <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-emerald-500 ring-2 ring-white" />
                  )}
                </div>

                <div>
                  <p className="text-xs font-bold text-brand-charcoal">
                    {assignedAdvisorName || "Sin asesor asignado aún"}
                  </p>
                  <p className="text-[11px] text-brand-charcoal/65">
                    {application?.assignedAdvisorEmail ||
                      (assignedAdvisorName
                        ? "Asesor Legal Titular • Supervisión activa"
                        : "En bolsa de asignación prioritaria")}
                  </p>
                </div>
              </div>
              <span
                className={`rounded-full px-3 py-1 text-[10px] font-bold uppercase ${
                  assignedAdvisorName
                    ? "bg-emerald-500/15 text-emerald-800"
                    : "bg-amber-500/15 text-amber-800"
                }`}
              >
                {assignedAdvisorName ? "Asignado" : "En Bolsa"}
              </span>
            </div>

            {canAccessConsularRoom ? (
              upcomingMeetings.length === 0 ? (
                <div className="rounded-2xl bg-brand-platinum/30 p-4 text-center text-xs text-brand-charcoal/65">
                  No tienes reuniones próximas agendadas en este momento.
                </div>
              ) : (
                <div className="space-y-2.5 pt-1">
                  {upcomingMeetings.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-3 rounded-2xl bg-brand-platinum/30 px-4 py-3 border border-brand-charcoal/10 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-brand-charcoal truncate">
                          {m.title}
                        </p>
                        <p className="text-[11px] text-brand-charcoal/65">
                          📅{" "}
                          {new Date(m.dateTime).toLocaleString("es-CO", {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </p>
                      </div>
                      {m.meetUrl && (
                        <a
                          href={m.meetUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-full bg-brand-charcoal hover:bg-brand-red px-3.5 py-2 text-[11px] font-bold text-white shrink-0 transition-colors shadow-xs"
                        >
                          <Video className="h-3.5 w-3.5 text-brand-red" />
                          <span>Meet</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : (
              <div className="rounded-2xl bg-brand-charcoal text-white p-5 border border-white/10 space-y-3">
                <div className="flex items-center gap-2 text-[10px] font-mono font-bold uppercase tracking-wider text-brand-red">
                  <Award className="h-3.5 w-3.5" />
                  <span>ADD-ON DISPONIBLE • PREPARACIÓN CONSULAR</span>
                </div>
                <p className="text-xs text-white/85 leading-relaxed">
                  ¿Ya se acerca tu nueva fecha? Agrega un{" "}
                  <strong className="text-white">
                    Simulacro de Entrevista 1-a-1
                  </strong>{" "}
                  en vivo por Google Meet para llegar con respuestas sólidas frente al cónsul.
                </p>
                <a
                  href={getWhatsAppUrl(
                    `Hola Global Visa Consulting, soy ${clientName} y quiero agregar el Add-on de Simulacro 1-a-1 a mi servicio de Adelanto de Cita.`
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full bg-brand-red hover:bg-brand-red/90 px-4 py-2 text-xs font-bold text-white transition-all"
                >
                  <span>Solicitar Simulacro 1-a-1</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              </div>
            )}
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}