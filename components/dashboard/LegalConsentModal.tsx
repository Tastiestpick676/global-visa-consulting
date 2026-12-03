// components/dashboard/LegalConsentModal.tsx
"use client";

import { useState } from "react";
import Link from "next/link";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase/config";
import {
  buildAuditLogEntry,
  CURRENT_TERMS_VERSION,
  formatDisplayName,
  recordSystemLog,
} from "@/lib/firebase/db";
import { UserProfile, VisaApplication } from "@/types/visa";
import {
  ShieldCheck,
  Lock,
  FileCheck2,
  ExternalLink,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";

interface LegalConsentModalProps {
  profile: UserProfile;
  application?: VisaApplication | null;
}

export function LegalConsentModal({
  profile,
  application,
}: LegalConsentModalProps) {
  const [acceptedCheckbox, setAcceptedCheckbox] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const cleanName = formatDisplayName(profile.fullName) || "Titular";

  const handleAcceptConsent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acceptedCheckbox || submitting) return;

    setSubmitting(true);
    setErrorMsg("");

    try {
      const now = new Date().toISOString();
      const userAgent =
        typeof navigator !== "undefined"
          ? navigator.userAgent.slice(0, 180)
          : "Web Portal";

      await updateDoc(doc(db, "users", profile.uid), {
        legalConsent: {
          accepted: true,
          version: CURRENT_TERMS_VERSION,
          acceptedAt: now,
          userAgent,
        },
        updatedAt: now,
      });

      if (application?.id) {
        const audit = buildAuditLogEntry(
          `Aceptación Explícita Ley 1581 & Términos (v${CURRENT_TERMS_VERSION})`,
          `${cleanName} autorizó expresamente el tratamiento de datos personales PII y aceptó los términos del servicio.`,
          cleanName,
          "client"
        );

        await updateDoc(doc(db, "applications", application.id), {
          auditLogs: [audit, ...(application.auditLogs || [])],
          updatedAt: now,
        }).catch(() => {});
      }

      await recordSystemLog({
        category: "IAM_GOVERNANCE",
        eventType: `Consentimiento Explícito Ley 1581 (v${CURRENT_TERMS_VERSION})`,
        outcome: "SUCCESS",
        actorEmail: profile.email,
        actorName: cleanName,
        actorRole: "client",
        targetResource: `Expediente ${profile.uid.slice(0, 8)} • Habeas Data`,
        details: `Aceptación expresa registrada para tratamiento PII Zero-Trust y términos legales (Versión ${CURRENT_TERMS_VERSION}).`,
      });
    } catch {
      setErrorMsg(
        "No se pudo registrar tu aceptación en este momento. Verifica tu conexión e inténtalo nuevamente."
      );
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-consent-title"
      className="fixed inset-0 z-50 bg-brand-charcoal/85 backdrop-blur-md flex items-center justify-center p-4 sm:p-6 font-sans"
    >
      <div className="w-full max-w-2xl rounded-3xl bg-brand-white border border-brand-charcoal/15 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Cabecera */}
        <div className="bg-brand-charcoal text-white px-6 sm:px-8 py-6 border-b border-white/10 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-red/20 px-3 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-brand-red">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>LEY 1581 DE 2012 • HABEAS DATA & ZERO-TRUST</span>
            </span>
            <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-mono text-[10px] font-bold text-white/80">
              v{CURRENT_TERMS_VERSION}
            </span>
          </div>

          <h2
            id="legal-consent-title"
            className="font-display text-xl sm:text-2xl font-bold text-white leading-tight pt-1"
          >
            Autorización de Tratamiento de Datos y Términos del Servicio
          </h2>
          <p className="text-xs text-white/75 leading-relaxed">
            Hola, <strong className="text-white">{cleanName}</strong>. Antes de
            acceder a tu expediente consular, confirma tu consentimiento expreso
            para la custodia de tus documentos e información personal.
          </p>
        </div>

        {/* Cuerpo */}
        <form
          onSubmit={handleAcceptConsent}
          className="p-6 sm:p-8 space-y-5 overflow-y-auto"
        >
          <div className="space-y-3 text-xs text-brand-charcoal/80">
            <div className="rounded-2xl bg-brand-platinum/45 border border-brand-charcoal/10 p-4 flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-charcoal text-white mt-0.5">
                <FileCheck2 className="h-4 w-4 text-brand-red" />
              </div>
              <div className="space-y-1">
                <p className="font-bold text-brand-charcoal">
                  1. Firma Privada Independiente de Embajadas
                </p>
                <p className="leading-relaxed">
                  Global Visa Consulting es una consultora privada de ingeniería
                  documental. La aprobación o negación de cualquier visa
                  corresponde exclusivamente a la autoridad consular de cada
                  país.
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-brand-platinum/45 border border-brand-charcoal/10 p-4 flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-charcoal text-white mt-0.5">
                <Lock className="h-4 w-4 text-brand-red" />
              </div>
              <div className="space-y-1">
                <p className="font-bold text-brand-charcoal">
                  2. Autorización Expresa Habeas Data (Ley 1581 de 2012)
                </p>
                <p className="leading-relaxed">
                  Autorizas de manera previa, expresa e informada el tratamiento
                  de tus datos personales y soportes sensibles (pasaporte,
                  identificación, información laboral y financiera) en nuestra
                  Bóveda Criptográfica con el único fin de gestionar tu trámite
                  migratorio.
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-brand-platinum/45 border border-brand-charcoal/10 p-4 flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-charcoal text-white mt-0.5">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
              </div>
              <div className="space-y-1">
                <p className="font-bold text-brand-charcoal">
                  3. Política de Retención y Purga Definitiva Zero-Trust
                </p>
                <p className="leading-relaxed">
                  Tus documentos solo son visibles para el especialista legal
                  asignado bajo trazabilidad SIEM, y serán purgados
                  definitivamente de nuestros servidores una vez concluido tu
                  proceso.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl bg-brand-platinum/30 border border-brand-charcoal/10 px-4 py-3">
            <span className="text-xs font-semibold text-brand-charcoal/75">
              ¿Deseas consultar el documento legal completo?
            </span>
            <Link
              href="/terminos"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-brand-red hover:underline"
            >
              <span>Leer Términos y Política</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </div>

          <label className="flex items-start gap-3 rounded-2xl border-2 border-brand-charcoal/15 bg-brand-white p-4 cursor-pointer hover:border-brand-red/50 transition-colors select-none">
            <input
              type="checkbox"
              checked={acceptedCheckbox}
              onChange={(e) => setAcceptedCheckbox(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-brand-charcoal/30 text-brand-red focus:ring-brand-red cursor-pointer"
            />
            <span className="text-xs font-semibold text-brand-charcoal leading-relaxed">
              He leído y acepto los{" "}
              <strong className="text-brand-charcoal">
                Términos, Condiciones y Política de Privacidad
              </strong>
              , y autorizo el tratamiento de mis datos personales bajo la Ley
              1581 de 2012.
            </span>
          </label>

          {errorMsg && (
            <div className="flex items-center gap-2 rounded-xl bg-brand-red/10 border border-brand-red/30 p-3.5 text-xs font-semibold text-brand-red">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={!acceptedCheckbox || submitting}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-brand-red hover:bg-brand-charcoal px-7 py-3.5 text-xs font-bold text-white shadow-md disabled:opacity-45 transition-all cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {submitting
                  ? "Registrando consentimiento..."
                  : "Aceptar y Continuar a mi Expediente"}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}