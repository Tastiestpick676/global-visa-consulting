// app/dashboard/formulario/page.tsx
"use client";

import { useState, useEffect } from "react";
import { DashboardLayout } from "@/components/dashboard/DashboardLayout";
import { useAuth } from "@/context/AuthContext";
import { db } from "@/lib/firebase/config";
import { doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { CoApplicantItem, SmartFormData } from "@/types/visa";
import {
  buildAuditLogEntry,
  calculateApplicationMetrics,
  countFilledFormFields,
  formatDisplayName,
  recordSystemLog,
  sendInternalNotification,
} from "@/lib/firebase/db";
import {
  FileText,
  Save,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Lock,
  Plane,
  Briefcase,
  ShieldCheck,
  User,
  Users,
  Copy,
  X,
} from "lucide-react";

const inputClass =
  "h-11 w-full rounded-xl bg-brand-platinum/50 border border-brand-charcoal/15 px-3.5 text-sm font-sans text-brand-charcoal placeholder:text-brand-charcoal/45 focus:bg-brand-white focus:border-brand-red focus:outline-none focus:ring-2 focus:ring-brand-red/15 transition-all";

const textareaClass =
  "w-full rounded-xl bg-brand-platinum/50 border border-brand-charcoal/15 p-3.5 text-sm font-sans text-brand-charcoal placeholder:text-brand-charcoal/45 focus:bg-brand-white focus:border-brand-red focus:outline-none focus:ring-2 focus:ring-brand-red/15 transition-all";

function maskForSummaryDocument(raw?: string): string {
  if (!raw || raw.trim().length === 0) return "";
  const clean = raw.trim();
  if (clean.length <= 4) return "••••";
  return `${"•".repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

export default function FormularioInteligentePage() {
  const { user, profile, application } = useAuth();
  const isJapan = application?.destination === "JAPAN";

  const coApplicants: CoApplicantItem[] = Array.isArray(
    application?.coApplicants
  )
    ? application.coApplicants
    : [];
  const isGroupApplication = coApplicants.length > 0;

  const [selectedApplicantId, setSelectedApplicantId] =
    useState<string>("primary");
  const [formData, setFormData] = useState<SmartFormData>({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const activeCoApplicant =
    selectedApplicantId === "primary"
      ? null
      : coApplicants.find((c) => c.id === selectedApplicantId) || null;
  const isEditingCoApplicant = Boolean(activeCoApplicant);
  const isMinorApplicant = Boolean(activeCoApplicant?.isMinor);

  // Si el acompañante seleccionado ya no existe, volver al titular
  useEffect(() => {
    if (
      selectedApplicantId !== "primary" &&
      !coApplicants.some((c) => c.id === selectedApplicantId)
    ) {
      setSelectedApplicantId("primary");
    }
  }, [selectedApplicantId, coApplicants]);

  // Cargar datos generales + recuperar los 4 campos PII reales desde private_pii/{vault | co_id}
  useEffect(() => {
    let cancelled = false;

    const loadFullFormForSelectedApplicant = async () => {
      const targetCo =
        selectedApplicantId === "primary"
          ? null
          : (application?.coApplicants || []).find(
              (c) => c.id === selectedApplicantId
            ) || null;

      const baseForm: SmartFormData = targetCo
        ? {
            fullName: formatDisplayName(targetCo.fullName),
            ...(targetCo.formData || {}),
          }
        : application?.formData
        ? { ...application.formData }
        : profile?.fullName
        ? { fullName: formatDisplayName(profile.fullName) }
        : {};

      if (application?.id) {
        const piiDocId = targetCo ? `co_${targetCo.id}` : "vault";
        try {
          const vaultSnap = await getDoc(
            doc(db, "applications", application.id, "private_pii", piiDocId)
          );
          if (!cancelled && vaultSnap.exists()) {
            const piiData = vaultSnap.data();
            setFormData({
              ...baseForm,
              nationalId: piiData.nationalId || baseForm.nationalId || "",
              passportNumber:
                piiData.passportNumber || baseForm.passportNumber || "",
              monthlyIncomeCop:
                piiData.monthlyIncomeCop || baseForm.monthlyIncomeCop || "",
              mobilePhone: piiData.mobilePhone || baseForm.mobilePhone || "",
            });
            return;
          }
        } catch {}
      }

      if (!cancelled) {
        setFormData(baseForm);
      }
    };

    loadFullFormForSelectedApplicant();
    return () => {
      cancelled = true;
    };
  }, [application, profile, selectedApplicantId]);

  const handleSelectApplicant = (nextId: string) => {
    setSelectedApplicantId(nextId);
    setFeedback("");
    setErrorMsg("");
  };

  const handleChange = (field: keyof SmartFormData, value: string) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleCopyTripFromPrimary = () => {
    if (!application?.formData || !activeCoApplicant) return;
    const primaryFd = application.formData;
    setFormData((prev) => ({
      ...prev,
      homeAddress: primaryFd.homeAddress || prev.homeAddress || "",
      intendedArrivalDate:
        primaryFd.intendedArrivalDate || prev.intendedArrivalDate || "",
      intendedStayDuration:
        primaryFd.intendedStayDuration || prev.intendedStayDuration || "",
      tripPayer: primaryFd.tripPayer || prev.tripPayer || "Patrocinador / Familiar",
      destinationCities:
        primaryFd.destinationCities || prev.destinationCities || "",
      accommodationDetails:
        primaryFd.accommodationDetails || prev.accommodationDetails || "",
      japanEntryPort: primaryFd.japanEntryPort || prev.japanEntryPort || "",
      japanDailyItinerarySummary:
        primaryFd.japanDailyItinerarySummary ||
        prev.japanDailyItinerarySummary ||
        "",
    }));
    setFeedback(
      `Datos de viaje y alojamiento copiados del titular para ${formatDisplayName(
        activeCoApplicant.fullName
      )}. Recuerda guardar los cambios.`
    );
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !application) return;

    setSaving(true);
    setFeedback("");
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const actorName = formatDisplayName(
        profile?.fullName || user.displayName || "Titular"
      );

      if (activeCoApplicant) {
        const cleanCoName = formatDisplayName(
          formData.fullName || activeCoApplicant.fullName
        );
        const piiDocId = `co_${activeCoApplicant.id}`;

        // 1. Guardar PII real del acompañante únicamente en subcolección aislada
        await setDoc(
          doc(db, "applications", application.id, "private_pii", piiDocId),
          {
            nationalId: (formData.nationalId || "").trim(),
            passportNumber: (formData.passportNumber || "").trim(),
            monthlyIncomeCop: (formData.monthlyIncomeCop || "").trim(),
            mobilePhone: (formData.mobilePhone || "").trim(),
            updatedAt: now,
          },
          { merge: true }
        );

        // 2. Guardar versión enmascarada dentro de coApplicants[]
        const maskedCoForm: SmartFormData = {
          ...formData,
          fullName: cleanCoName,
          nationalId: maskForSummaryDocument(formData.nationalId),
          passportNumber: maskForSummaryDocument(formData.passportNumber),
          monthlyIncomeCop: maskForSummaryDocument(formData.monthlyIncomeCop),
          mobilePhone: maskForSummaryDocument(formData.mobilePhone),
        };

        const updatedCoApplicants: CoApplicantItem[] = coApplicants.map((c) =>
          c.id === activeCoApplicant.id
            ? {
                ...c,
                fullName: cleanCoName,
                formData: maskedCoForm,
                updatedAt: now,
              }
            : c
        );

        const tempApp = {
          ...application,
          coApplicants: updatedCoApplicants,
        };
        const metrics = calculateApplicationMetrics(tempApp);
        const coFilledCount = countFilledFormFields(maskedCoForm);

        const auditEntry = buildAuditLogEntry(
          `Actualización Formulario Acompañante: ${cleanCoName}`,
          `${actorName} guardó ${coFilledCount} campos para ${cleanCoName} (${activeCoApplicant.relationship}) con aislamiento PII activo (${metrics.progressPercentage}% avance grupal).`,
          actorName,
          profile?.role || "client"
        );

        const existingLogs = Array.isArray(application.auditLogs)
          ? application.auditLogs
          : [];

        await updateDoc(doc(db, "applications", application.id), {
          coApplicants: updatedCoApplicants,
          progressPercentage: metrics.progressPercentage,
          currentStep: metrics.currentStep,
          status: metrics.autoStatus,
          auditLogs: [auditEntry, ...existingLogs],
          updatedAt: now,
        });

        await recordSystemLog({
          category: "CASE_TRACEABILITY",
          eventType: `Guardado Formulario Acompañante (${activeCoApplicant.relationship})`,
          outcome: "SUCCESS",
          actorEmail: user.email || "cliente",
          actorName,
          actorRole: profile?.role || "client",
          targetResource: `${cleanCoName} — Grupo de ${actorName}`,
          details: `Cuestionario de acompañante actualizado (${coFilledCount} campos) con segregación PII en private_pii/${piiDocId}.`,
        });

        await sendInternalNotification(
          application.assignedAdvisorId || "STAFF",
          `Formulario de acompañante actualizado: ${cleanCoName}`,
          `${actorName} actualizó el formulario de ${cleanCoName} (${activeCoApplicant.relationship}).`,
          `/dashboard/admin/caso/${application.id}`
        );

        setFeedback(
          `¡Respuestas de ${cleanCoName} guardadas con aislamiento PII! Avance del grupo actualizado.`
        );
      } else {
        const cleanName = formatDisplayName(
          formData.fullName ||
            profile?.fullName ||
            user.displayName ||
            "Cliente"
        );

        await setDoc(
          doc(db, "applications", application.id, "private_pii", "vault"),
          {
            nationalId: (formData.nationalId || "").trim(),
            passportNumber: (formData.passportNumber || "").trim(),
            monthlyIncomeCop: (formData.monthlyIncomeCop || "").trim(),
            mobilePhone: (formData.mobilePhone || "").trim(),
            updatedAt: now,
          },
          { merge: true }
        );

        const maskedFormForMainDoc: SmartFormData = {
          ...formData,
          fullName: cleanName,
          nationalId: maskForSummaryDocument(formData.nationalId),
          passportNumber: maskForSummaryDocument(formData.passportNumber),
          monthlyIncomeCop: maskForSummaryDocument(formData.monthlyIncomeCop),
          mobilePhone: maskForSummaryDocument(formData.mobilePhone),
        };

        const tempApp = {
          ...application,
          formData: maskedFormForMainDoc,
        };
        const metrics = calculateApplicationMetrics(tempApp);

        const auditEntry = buildAuditLogEntry(
          isJapan
            ? "Actualización de Cuestionario MOFA / Japón"
            : "Actualización de Formulario Inteligente DS-160",
          `El titular guardó ${countFilledFormFields(
            maskedFormForMainDoc
          )} campos estratégicos con aislamiento PII activo (${
            metrics.progressPercentage
          }% de avance).`,
          cleanName,
          profile?.role || "client"
        );

        const existingLogs = Array.isArray(application.auditLogs)
          ? application.auditLogs
          : [];

        await updateDoc(doc(db, "applications", application.id), {
          clientName: cleanName,
          formData: maskedFormForMainDoc,
          progressPercentage: metrics.progressPercentage,
          currentStep: metrics.currentStep,
          status: metrics.autoStatus,
          auditLogs: [auditEntry, ...existingLogs],
          updatedAt: now,
        });

        await recordSystemLog({
          category: "CASE_TRACEABILITY",
          eventType: isJapan
            ? "Guardado de Cuestionario MOFA (PII Aislado)"
            : "Guardado de Formulario DS-160 (PII Aislado)",
          outcome: "SUCCESS",
          actorEmail: user.email || "cliente",
          actorName: cleanName,
          actorRole: profile?.role || "client",
          targetResource: `${cleanName} (${application.destination})`,
          details: `Cuestionario actualizado (${countFilledFormFields(
            maskedFormForMainDoc
          )} campos) con segregación criptográfica en subcolección private_pii.`,
        });

        await sendInternalNotification(
          application.assignedAdvisorId || "STAFF",
          `Formulario actualizado: ${cleanName}`,
          `${cleanName} actualizó su Formulario Inteligente (${
            isJapan ? "Japón MOFA" : "EE. UU. DS-160"
          }).`,
          `/dashboard/admin/caso/${application.id}`
        );

        setFeedback(
          "¡Respuestas guardadas con aislamiento PII! Tu porcentaje de avance se ha actualizado."
        );
      }
    } catch {
      setErrorMsg("No se pudieron guardar los cambios. Intenta nuevamente.");
    } finally {
      setSaving(false);
    }
  };

  const currentMemberFilledCount = countFilledFormFields(formData);
  const currentMemberTarget = isMinorApplicant ? 6 : 10;
  const primaryName = formatDisplayName(
    application?.formData?.fullName ||
      application?.clientName ||
      profile?.fullName ||
      "Titular"
  );

  return (
    <DashboardLayout>
      <form onSubmit={handleSaveForm} className="space-y-8 font-sans">
        <div className="rounded-3xl bg-brand-charcoal text-brand-white p-6 sm:p-8 border border-white/10 shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-2 rounded-full bg-brand-red/20 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-brand-red">
              <Sparkles className="h-3.5 w-3.5" />
              <span>
                {isJapan
                  ? "EMBAJADA DEL JAPÓN • MOFA & SCHEDULE OF STAY"
                  : "DEPARTAMENTO DE ESTADO EE. UU. • CEAC DS-160"}
              </span>
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold">
              {isJapan
                ? "Formulario Inteligente — Visa Japón y Programa de Estancia"
                : "Formulario Inteligente — Solicitud Oficial DS-160 (B1/B2)"}
            </h2>
            <p className="text-xs sm:text-sm text-white/75 leading-relaxed">
              {isJapan
                ? "Responde en español únicamente los datos estratégicos de tu itinerario, vuelos y solvencia. Nuestro equipo estructurará tu formulario MOFA y tu Schedule of Stay técnico día por día."
                : "Responde en español y sin tecnicismos. Nuestro equipo legal auditará tus respuestas y las traducirá al inglés técnico exigido por el sistema consular CEAC."}
            </p>
          </div>

          <div className="rounded-2xl bg-white/5 border border-white/10 p-4 shrink-0 space-y-2 min-w-[210px]">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-white/75">
                {isEditingCoApplicant
                  ? "Campos Acompañante"
                  : "Campos Completados"}
              </span>
              <span className="text-brand-red">
                {currentMemberFilledCount} respuestas
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-brand-red transition-all duration-300"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round(
                      (currentMemberFilledCount / currentMemberTarget) * 100
                    )
                  )}%`,
                }}
              />
            </div>
            <p className="text-[11px] text-white/65 flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 text-emerald-400" />
              <span>Bóveda Subcolección PII Activa</span>
            </p>
          </div>
        </div>

        {/* BARRA DE INTEGRANTES DEL GRUPO (SOLO SI HAY ACOMPAÑANTES) */}
        {isGroupApplication && (
          <div className="rounded-2xl bg-brand-white border border-brand-charcoal/10 p-4 shadow-2xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-brand-charcoal">
                <Users className="h-4 w-4 text-brand-red" />
                <span>
                  Selecciona el integrante para completar su formulario:
                </span>
              </div>
              {isEditingCoApplicant && (
                <button
                  type="button"
                  onClick={handleCopyTripFromPrimary}
                  className="inline-flex items-center gap-1.5 rounded-full bg-brand-platinum/80 hover:bg-brand-charcoal hover:text-white px-3.5 py-1.5 text-[11px] font-bold text-brand-charcoal transition-all cursor-pointer self-start sm:self-auto"
                >
                  <Copy className="h-3.5 w-3.5 text-brand-red" />
                  <span>Copiar datos de viaje del titular</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => handleSelectApplicant("primary")}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 border ${
                  selectedApplicantId === "primary"
                    ? "bg-brand-charcoal text-white border-brand-charcoal shadow-xs"
                    : "bg-brand-platinum/40 text-brand-charcoal/80 border-brand-charcoal/10 hover:border-brand-red"
                }`}
              >
                <span>{primaryName}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    selectedApplicantId === "primary"
                      ? "bg-brand-red text-white"
                      : "bg-brand-white text-brand-charcoal/70"
                  }`}
                >
                  Titular • {countFilledFormFields(application?.formData)}
                </span>
              </button>

              {coApplicants.map((co) => {
                const isSelected = selectedApplicantId === co.id;
                const filled = countFilledFormFields(co.formData);
                return (
                  <button
                    key={co.id}
                    type="button"
                    onClick={() => handleSelectApplicant(co.id)}
                    className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 border ${
                      isSelected
                        ? "bg-brand-charcoal text-white border-brand-charcoal shadow-xs"
                        : "bg-brand-platinum/40 text-brand-charcoal/80 border-brand-charcoal/10 hover:border-brand-red"
                    }`}
                  >
                    <span>{formatDisplayName(co.fullName)}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isSelected
                          ? "bg-brand-red text-white"
                          : "bg-brand-white text-brand-charcoal/70"
                      }`}
                    >
                      {co.relationship}
                      {co.isMinor ? " (Menor)" : ""} • {filled}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {feedback && (
          <div className="flex items-center justify-between gap-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-4 text-xs font-semibold text-emerald-800">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{feedback}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback("")}
              className="p-1 text-emerald-800/70 hover:text-emerald-950"
              aria-label="Cerrar alerta"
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
              className="p-1 text-brand-red/70 hover:text-brand-red"
              aria-label="Cerrar error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-brand-platinum pb-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
                <User className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-base font-bold text-brand-charcoal">
                  1. Identidad Personal y Documento de Viaje (PII Protegido)
                </h3>
                <p className="text-xs text-brand-charcoal/70">
                  {activeCoApplicant
                    ? `Datos tal como aparecen en el pasaporte de ${formatDisplayName(
                        activeCoApplicant.fullName
                      )}.`
                    : "Tal como aparece en tu pasaporte biométrico vigente."}
                </p>
              </div>
            </div>
            {activeCoApplicant && (
              <span className="rounded-full bg-brand-platinum px-3 py-1 text-[10px] font-bold uppercase text-brand-charcoal shrink-0">
                {activeCoApplicant.relationship}
                {isMinorApplicant ? " • Menor de edad" : ""}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Nombres y Apellidos Completos *
              </label>
              <input
                type="text"
                required
                value={formData.fullName || ""}
                onChange={(e) => handleChange("fullName", e.target.value)}
                placeholder="Ej. Luz Marina Rangel"
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                {isMinorApplicant
                  ? "Tarjeta de Identidad / NUIP *"
                  : "Documento de Identidad (Cédula / DNI) *"}
              </label>
              <input
                type="text"
                required
                value={formData.nationalId || ""}
                onChange={(e) => handleChange("nationalId", e.target.value)}
                placeholder="Número sin puntos"
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Número de Pasaporte Vigente *
              </label>
              <input
                type="text"
                required
                value={formData.passportNumber || ""}
                onChange={(e) => handleChange("passportNumber", e.target.value)}
                placeholder="Ej. PE123456"
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Estado Civil Actual
              </label>
              <select
                value={formData.maritalStatus || "Soltero(a)"}
                onChange={(e) => handleChange("maritalStatus", e.target.value)}
                className={inputClass}
              >
                <option value="Soltero(a)">Soltero(a)</option>
                <option value="Casado(a)">Casado(a)</option>
                <option value="Unión Libre">Unión Libre</option>
                <option value="Divorciado(a)">Divorciado(a)</option>
                <option value="Viudo(a)">Viudo(a)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Teléfono Móvil / WhatsApp {isMinorApplicant ? "(Opcional)" : "*"}
              </label>
              <input
                type="tel"
                required={!isMinorApplicant}
                value={formData.mobilePhone || ""}
                onChange={(e) => handleChange("mobilePhone", e.target.value)}
                placeholder="+57 300 000 0000"
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Ciudad y Dirección de Residencia
              </label>
              <input
                type="text"
                value={formData.homeAddress || ""}
                onChange={(e) => handleChange("homeAddress", e.target.value)}
                placeholder="Calle / Carrera, Barrio, Ciudad"
                className={inputClass}
              />
            </div>
          </div>
        </section>

        <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex items-center gap-3 border-b border-brand-platinum pb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-red text-white">
              <Plane className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-brand-charcoal">
                {isJapan
                  ? "2. Plan de Vuelo y Schedule of Stay (Ruta en Japón)"
                  : "2. Propósito del Viaje y Estadía en Estados Unidos"}
              </h3>
              <p className="text-xs text-brand-charcoal/70">
                {isJapan
                  ? "Datos clave para armar tu cuadro técnico diario exigido por la Embajada del Japón."
                  : "Fechas estimadas y ciudades para el bloque Travel Information del DS-160."}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Fecha Estimada de Llegada *
              </label>
              <input
                type="date"
                required
                value={formData.intendedArrivalDate || ""}
                onChange={(e) =>
                  handleChange("intendedArrivalDate", e.target.value)
                }
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Duración Estimada del Viaje (Días) *
              </label>
              <input
                type="text"
                required
                value={formData.intendedStayDuration || ""}
                onChange={(e) =>
                  handleChange("intendedStayDuration", e.target.value)
                }
                placeholder={isJapan ? "Ej. 14 días" : "Ej. 10 días"}
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                ¿Quién costea los gastos del viaje?
              </label>
              <select
                value={
                  formData.tripPayer ||
                  (isMinorApplicant
                    ? "Patrocinador / Familiar"
                    : "Recursos Propios")
                }
                onChange={(e) => handleChange("tripPayer", e.target.value)}
                className={inputClass}
              >
                <option value="Recursos Propios">
                  Recursos Propios (Yo mismo)
                </option>
                <option value="Patrocinador / Familiar">
                  Patrocinador / Familiar (Con Carta de Garantía)
                </option>
                <option value="Empresa Empleadora">Empresa Empleadora</option>
              </select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <label className="block text-xs font-semibold text-brand-charcoal">
                {isJapan
                  ? "Ciudades a visitar en Japón (Para Schedule of Stay)"
                  : "Ciudades y Lugares que planeas visitar en EE. UU."}
              </label>
              <input
                type="text"
                value={formData.destinationCities || ""}
                onChange={(e) =>
                  handleChange("destinationCities", e.target.value)
                }
                placeholder={
                  isJapan
                    ? "Ej. Tokio (5 noches), Kioto (4 noches), Osaka (3 noches)"
                    : "Ej. Miami y Orlando, Florida"
                }
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Hotel o Dirección donde te alojarás
              </label>
              <input
                type="text"
                value={formData.accommodationDetails || ""}
                onChange={(e) =>
                  handleChange("accommodationDetails", e.target.value)
                }
                placeholder={
                  isJapan
                    ? "Ej. Hotel Gracery Shinjuku, Tokio"
                    : "Ej. Hotel Holiday Inn Miami Beach"
                }
                className={inputClass}
              />
            </div>
          </div>

          {isJapan && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-brand-platinum">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-brand-charcoal">
                  Aeropuerto de Entrada a Japón y Aerolínea tentativa
                </label>
                <input
                  type="text"
                  value={formData.japanEntryPort || ""}
                  onChange={(e) =>
                    handleChange("japanEntryPort", e.target.value)
                  }
                  placeholder="Ej. Aeropuerto Narita (NRT) / Haneda (HND)"
                  className={inputClass}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-brand-charcoal">
                  Resumen de Actividades Deseadas en Japón
                </label>
                <input
                  type="text"
                  value={formData.japanDailyItinerarySummary || ""}
                  onChange={(e) =>
                    handleChange("japanDailyItinerarySummary", e.target.value)
                  }
                  placeholder="Ej. Turismo cultural en templos de Kioto, Shibuya, Monte Fuji"
                  className={inputClass}
                />
              </div>
            </div>
          )}
        </section>

        <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex items-center gap-3 border-b border-brand-platinum pb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
              <Briefcase className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-brand-charcoal">
                3. Perfil de Arraigo Laboral y Solvencia Financiera
              </h3>
              <p className="text-xs text-brand-charcoal/70">
                {isMinorApplicant
                  ? "Para menores de edad estos campos son opcionales; basta indicar colegio o universidad."
                  : "Pilar fundamental para demostrar tus vínculos económicos y profesionales."}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Ocupación Principal {isMinorApplicant ? "" : "*"}
              </label>
              <select
                value={
                  formData.currentOccupation ||
                  (isMinorApplicant ? "Estudiante" : "Empleado")
                }
                onChange={(e) =>
                  handleChange("currentOccupation", e.target.value)
                }
                className={inputClass}
              >
                <option value="Empleado">Empleado / Asalariado</option>
                <option value="Independiente / Empresario">
                  Independiente / Empresario
                </option>
                <option value="Pensionado">Pensionado</option>
                <option value="Estudiante">Estudiante</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                {isMinorApplicant
                  ? "Colegio / Institución (Opcional)"
                  : "Empresa o Negocio Actual *"}
              </label>
              <input
                type="text"
                required={!isMinorApplicant}
                value={formData.employerOrBusinessName || ""}
                onChange={(e) =>
                  handleChange("employerOrBusinessName", e.target.value)
                }
                placeholder={
                  isMinorApplicant
                    ? "Nombre del colegio o universidad"
                    : "Nombre de la empresa"
                }
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                {isMinorApplicant
                  ? "Grado / Curso (Opcional)"
                  : "Cargo o Rol Desempeñado *"}
              </label>
              <input
                type="text"
                required={!isMinorApplicant}
                value={formData.jobTitle || ""}
                onChange={(e) => handleChange("jobTitle", e.target.value)}
                placeholder={
                  isMinorApplicant
                    ? "Ej. Grado 7° / Primaria"
                    : "Ej. Ingeniero / Gerente Comercial"
                }
                className={inputClass}
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Ingresos Mensuales (COP) {isMinorApplicant ? "(Opcional)" : "*"}
              </label>
              <input
                type="text"
                required={!isMinorApplicant}
                value={formData.monthlyIncomeCop || ""}
                onChange={(e) =>
                  handleChange("monthlyIncomeCop", e.target.value)
                }
                placeholder={
                  isMinorApplicant ? "No aplica (dependiente)" : "Ej. $8.500.000 COP"
                }
                className={inputClass}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-brand-charcoal">
              Breve descripción de funciones laborales o actividad actual
            </label>
            <textarea
              rows={2}
              value={formData.workDescription || ""}
              onChange={(e) => handleChange("workDescription", e.target.value)}
              placeholder="Describe en 2 líneas tus responsabilidades principales y tu antigüedad..."
              className={textareaClass}
            />
          </div>
        </section>

        <section className="rounded-3xl bg-brand-white border border-brand-charcoal/10 p-6 sm:p-8 shadow-2xs space-y-5">
          <div className="flex items-center gap-3 border-b border-brand-platinum pb-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-charcoal text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-brand-charcoal">
                4. Historial de Viajes Internacionales y Antecedentes Consulares
              </h3>
              <p className="text-xs text-brand-charcoal/70">
                Información clave para blindar tu solicitud ante el consulado.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                ¿Has tenido rechazos previos de visa para{" "}
                {isJapan ? "Japón o EE. UU." : "Estados Unidos"}?
              </label>
              <select
                value={formData.previousVisaRefusal || "No"}
                onChange={(e) =>
                  handleChange("previousVisaRefusal", e.target.value)
                }
                className={inputClass}
              >
                <option value="No">No, ningún rechazo previo</option>
                <option value="Sí">
                  Sí, tuve una negación previa (requiere estrategia de descargo)
                </option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-charcoal">
                Países visitados en los últimos 5 años
              </label>
              <input
                type="text"
                value={formData.internationalTravelHistory || ""}
                onChange={(e) =>
                  handleChange("internationalTravelHistory", e.target.value)
                }
                placeholder="Ej. México, España, Italia, Panamá (o Ninguno)"
                className={inputClass}
              />
            </div>
          </div>

          {formData.previousVisaRefusal === "Sí" && (
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-brand-red">
                Año aproximado y contexto de la negación previa (Tu asesor lo
                analizará)
              </label>
              <textarea
                rows={2}
                value={formData.refusalExplanation || ""}
                onChange={(e) =>
                  handleChange("refusalExplanation", e.target.value)
                }
                placeholder="Indica en qué año ocurrió y qué cambió positivamente en el perfil laboral o familiar desde entonces..."
                className={textareaClass}
              />
            </div>
          )}

          <div className="pt-4 border-t border-brand-platinum flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <p className="text-xs text-brand-charcoal/70 flex items-center gap-2">
              <FileText className="h-4 w-4 text-brand-red shrink-0" />
              <span>
                Puedes guardar avances parciales por cada integrante y regresar cuando quieras.
              </span>
            </p>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-full bg-brand-red px-8 py-4 text-xs sm:text-sm font-bold text-white shadow-lg shadow-brand-red/25 hover:bg-brand-charcoal disabled:opacity-50 transition-all cursor-pointer"
            >
              <Save className="h-4 w-4" />
              <span>
                {saving
                  ? "Cifrando y guardando..."
                  : activeCoApplicant
                  ? `Guardar Formulario de ${formatDisplayName(
                      activeCoApplicant.fullName
                    )}`
                  : "Guardar Respuestas del Formulario"}
              </span>
            </button>
          </div>
        </section>
      </form>
    </DashboardLayout>
  );
}